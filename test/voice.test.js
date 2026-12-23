// Run with: npm test   (plain node: no browser, no microphone, no network)
//
// Loads the REAL frontend/voice.js (unmodified) into a `vm` sandbox with a scripted
// fake SpeechRecognition and a fake clock, then replays transcripts the way Chrome
// delivers them (interim results, then a final with alternatives). A pass proves the
// wake/command logic; it does NOT prove how a real recognizer hears a real voice —
// that is what docs/MANUAL_CHECKS.md is for.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VOICE_SRC = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'voice.js'), 'utf8');
const HINDI_SRC = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'hindi.js'), 'utf8');
const CONTEXT_SRC = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'context.js'), 'utf8');
const INTENT_SRC = fs.readFileSync(path.join(__dirname, '..', 'shared', 'intent.js'), 'utf8');

function makeEnv(opts = {}) {
  // ---- fake clock
  let now = 1_000_000;
  let timerSeq = 0;
  const timers = new Map();
  const setTimeout_ = (fn, ms) => { const id = ++timerSeq; timers.set(id, { at: now + Math.max(0, ms || 0), fn }); return id; };
  const clearTimeout_ = (id) => { timers.delete(id); };
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at || (t.at === next.t.at && id < next.id))) next = { id, t };
      if (!next) break;
      timers.delete(next.id);
      now = next.t.at;
      next.t.fn();
    }
    now = end;
  }

  // ---- fake recognizer
  const recs = [];
  const stats = { start: 0, stop: 0, abort: 0, throwNext: null };
  const speech = opts.speech || null; // { status, installs, phrases } = Chrome's on-device recognition
  class FakeRecognition {
    constructor() { this.running = false; this.results = []; recs.push(this); }
    start(track) {
      stats.start++;
      this.track = track;
      if (stats.throwNext) { const name = stats.throwNext; stats.throwNext = null; const e = new Error(name); e.name = name; throw e; }
      if (this.running) { const e = new Error('already started'); e.name = 'InvalidStateError'; throw e; }
      this.running = true;
      this.results = [];
      setTimeout_(() => { this.onstart && this.onstart(); this.onaudiostart && this.onaudiostart(); }, 0);
    }
    stop() {
      stats.stop++;
      if (!this.running) return;
      // stop() finalizes the open (interim) result, then ends the session.
      const open = this.results.findIndex((r) => !r.isFinal);
      if (open !== -1) this._emit(open, [this.results[open][0].transcript], true);
      this._end();
    }
    abort() { stats.abort++; if (this.running) this._end(); }
    _end() { this.running = false; setTimeout_(() => this.onend && this.onend(), 0); }
    _emit(idx, alts, isFinal) {
      const r = alts.map((t) => ({ transcript: t }));
      r.isFinal = isFinal;
      this.results[idx] = r;
      this.onresult && this.onresult({ resultIndex: idx, results: this.results });
    }
  }

  // ---- sandbox
  const events = [];
  const logs = [];
  const commands = [];
  const alts = [];
  const listeners = {};
  const ctx = {
    console: { log() {}, warn() {}, info() {}, error() {} },
    setTimeout: setTimeout_, clearTimeout: clearTimeout_,
    setInterval: () => 0, clearInterval: () => {},
    Promise,
    Date: class extends Date { static now() { return now; } },
    alert: () => {},
    CustomEvent: class { constructor(name, init) { this.type = name; this.detail = init && init.detail; } },
    dispatchEvent: (e) => { events.push({ name: e.type, detail: e.detail, at: now }); return true; },
    addEventListener: (n, fn) => { (listeners[n] = listeners[n] || []).push(fn); }, removeEventListener: () => {},
    document: { hidden: false, addEventListener: () => {} },
    AkonDebug: { log: (m, l) => logs.push(`${l || 'info'}: ${m}`) },
    IRIS_FLAGS: opts.flags || undefined
  };
  if (opts.getUserMedia) ctx.navigator = { mediaDevices: { getUserMedia: opts.getUserMedia } };
  if (speech) {
    FakeRecognition.available = async () => speech.status;
    FakeRecognition.install = async () => { if (speech.installs) speech.status = 'available'; return !!speech.installs; };
    ctx.SpeechRecognitionPhrase = class { constructor(phrase, boost) { this.phrase = phrase; this.boost = boost; } };
  }
  if (!opts.noRecognition) ctx.webkitSpeechRecognition = FakeRecognition;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(INTENT_SRC, ctx, { filename: 'intent.js' });
  if (opts.context) vm.runInContext(CONTEXT_SRC, ctx, { filename: 'context.js' });
  vm.runInContext(HINDI_SRC, ctx, { filename: 'hindi.js' });
  vm.runInContext(VOICE_SRC, ctx, { filename: 'voice.js' });
  const VC = vm.runInContext('VoiceControl', ctx);

  VC.init((command, transcript, alternatives) => {
    commands.push(command);
    alts.push(alternatives);
    if (!Array.isArray(alternatives)) throw new Error('alternatives must be an array');
    return Promise.resolve();
  });
  VC.start();
  advance(10);

  const rec = () => recs[recs.length - 1];
  let idx = 0;
  // Speak one utterance: progressive interims, then a final (optionally with alternates).
  function say(text, { final = text, alts = [], step = 250, noFinal = false, at } = {}) {
    const i = at !== undefined ? at : idx++;
    const words = text.split(' ');
    for (let k = 1; k <= words.length; k++) { rec()._emit(i, [words.slice(0, k).join(' ')], false); advance(step); }
    if (!noFinal) { rec()._emit(i, [final, ...alts], true); advance(step); }
    return i;
  }
  const flush = () => advance(50); // let dispatched promises settle

  const talk = () => (listeners['iris:talking'] || []).forEach((fn) => fn({}));

  return { VC, talk, say, advance, rec, recs, stats, events, logs, commands, alts, flush,
    meant: (c) => { const i = ctx.AkonIntent.extractIntent(c); return ctx.IrisContext.misheard(i, [], []).type; },
    wakes: () => events.filter((e) => e.name === 'akon:wake').length,
    phases: () => events.filter((e) => e.name === 'akon:phase').map((e) => e.detail.phase),
    lastPhase: () => { const p = events.filter((e) => e.name === 'akon:phase'); return p.length ? p[p.length - 1].detail : null; },
    nextIdx: () => idx, setIdx: (n) => { idx = n; } };
}

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS  voice ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  voice ${name}\n      ${err.message}`);
  }
}
const eq = (a, b, what) => {
  const A = JSON.stringify(a);
  const B = JSON.stringify(b);
  if (A !== B) throw new Error(`${what || 'value'}: expected ${B}, got ${A}`);
};
const ok = (cond, what) => { if (!cond) throw new Error(what); };
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // ---------------- B1: repeated wake words
  await test('"iris iris" -> wake only, no song', async () => {
    const e = makeEnv();
    e.say('iris iris'); await tick(); e.flush();
    eq(e.commands, [], 'commands');
    ok(e.wakes() >= 1, 'should have woken');
    eq(e.lastPhase().phase, 'listening', 'phase');
  });
  await test('"iris iris play x" -> ["play x"]', async () => {
    const e = makeEnv();
    e.say('iris iris play x'); await tick();
    eq(e.commands, ['play x'], 'commands');
  });
  await test('"iris play iris" -> ["play iris"] (the song)', async () => {
    const e = makeEnv();
    e.say('iris play iris'); await tick();
    eq(e.commands, ['play iris'], 'commands');
  });
  await test('"iris play believer" -> ["play believer"]', async () => {
    const e = makeEnv();
    e.say('iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('"iris play believer" keeps the recognizer alternatives as an array', async () => {
    const e = makeEnv();
    e.say('iris play believer', { alts: ['iris play beliver'] }); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });

  // ---------------- B4: no forced stop after a bare wake
  await test('"iris", 1.5 s pause, "play believer" -> ["play believer"], no forced stop()', async () => {
    const e = makeEnv();
    e.say('iris');               // Chrome finalizes the bare wake word
    e.advance(1500);
    e.say('play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
    eq(e.stats.stop, 0, 'recognition.stop() calls');
  });
  await test('"iris" held open by music (no final), 1.5 s pause, then words -> ["play believer"], no stop() before the words', async () => {
    const e = makeEnv();
    const i = e.say('iris', { noFinal: true });
    e.advance(1500);
    eq(e.stats.stop, 0, 'stop() during the pause');
    e.rec()._emit(i, ['iris play'], false); e.advance(200);
    e.rec()._emit(i, ['iris play believer'], false); e.advance(200);
    e.rec()._emit(i, ['iris play believer'], true); e.advance(100); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('a bare wake that never finalizes is not replayed after the window lapses', async () => {
    const e = makeEnv();
    e.say('iris', { noFinal: true });
    e.advance(9000);                              // window (8 s) lapses -> idle
    eq(e.lastPhase().phase, 'idle', 'phase after lapse');
    e.rec().abort(); e.advance(400);              // session ends with the stale interim
    eq(e.lastPhase().phase, 'idle', 'phase after session end');
    eq(e.commands, [], 'commands');
  });

  // ---------------- review regressions (v6 code review)
  await test('"iris iris by goo goo dolls" keeps the title (v5: "iris by goo goo dolls")', async () => {
    const e = makeEnv();
    e.say('iris iris by goo goo dolls'); await tick();
    eq(e.commands, ['iris by goo goo dolls'], 'commands');
  });
  await test('"iris irish rover" keeps the title (v5: "irish rover")', async () => {
    const e = makeEnv();
    e.say('iris irish rover'); await tick();
    eq(e.commands, ['irish rover'], 'commands');
  });
  await test('fuzzy "eris" turned down by its final closes the window (next sentence is not a command)', async () => {
    const e = makeEnv();
    e.say('eris is a goddess'); await tick();
    e.say('you were here yesterday'); await tick();
    eq(e.commands, [], 'commands');
    eq(e.lastPhase().phase, 'idle', 'phase');
  });
  await test('bare "iris" held open past the window is discarded, not re-woken by later words', async () => {
    const e = makeEnv();
    const i = e.say('iris', { noFinal: true });
    const aborts = e.stats.abort;
    e.advance(9000);
    ok(e.stats.abort > aborts, 'stale utterance not discarded');
    e.advance(500);
    eq(e.lastPhase().phase, 'idle', 'phase');
    ok(e.rec().running, 'recognizer restarted');
    eq(e.commands, [], 'commands');
  });
  await test('watchdog does not fire before the first session starts (permission prompt open)', async () => {
    const e = makeEnv();
    e.VC.stop();
    // start() whose session never reports onstart (Chrome waiting on the permission prompt)
    e.rec().start = function () { e.stats.start++; };
    e.VC.start();
    const aborts = e.stats.abort;
    e.advance(60000);
    eq(e.stats.abort, aborts, 'abort() calls while the prompt is open');
  });
  await test('during an automatic mic retry the mic button turns the mic ON, not off', async () => {
    const e = makeEnv();
    e.rec().start = function () { e.stats.start++; }; // retry attempt never reports audio
    e.rec().onerror({ error: 'audio-capture' });
    e.advance(1500);                 // recovery attempt in flight
    eq(e.VC.isEnabled(), false, 'isEnabled during recovery');
  });

  // ---------------- a voice in the microphone but no words from Chrome (real log, 2026-12-23)
  await test('voice over the music but no words for 4 s -> new recognizer, not after 25 s', async () => {
    const e = makeEnv();
    e.talk(); e.advance(4500);
    eq(e.recs.length, 2, 'recognizers');
    ok(e.rec().running, 'new one should be running');
  });
  await test('after "Iris", the new recognizer still takes "pause" without "Iris"', async () => {
    const e = makeEnv();
    e.say('iris', { final: 'all' }); // the wake was seen, the command was not
    e.advance(2000);
    e.talk(); e.advance(4500);
    eq(e.recs.length, 2, 'recognizers');
    e.setIdx(0);
    e.advance(3000);
    e.say('pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('words arriving after the voice -> the recognizer is left alone', async () => {
    const e = makeEnv();
    e.talk(); e.advance(1000);
    e.say('hello there'); e.advance(6000);
    eq(e.recs.length, 1, 'recognizers');
  });
  await test('noise without words -> at most one new recognizer in 15 s', async () => {
    const e = makeEnv();
    for (let i = 0; i < 28; i++) { e.talk(); e.advance(500); }
    eq(e.recs.length, 2, 'recognizers');
  });
  await test('muted: a voice never starts a recognizer', async () => {
    const e = makeEnv();
    e.talk(); e.VC.stop(); e.advance(6000); e.talk(); e.advance(6000);
    eq(e.recs.length, 1, 'recognizers');
  });
  await test('wake dropped in the final: another reading with the command is used', async () => {
    const e = makeEnv();
    e.say('iris', { final: 'all', alts: ['paul', 'pause'] }); await tick();
    eq(e.commands, ['pause'], 'commands');
  });

  // ---------------- B5: wake word dropped in the final
  await test('interim "iris play x" then final "i risk play x" -> still runs "play x"', async () => {
    const e = makeEnv();
    e.say('iris play x', { final: 'i risk play x' }); await tick();
    eq(e.commands, ['play x'], 'commands');
  });
  await test('interim "iris play x" then final "play x" (wake dropped entirely) -> "play x"', async () => {
    const e = makeEnv();
    e.say('iris play x', { final: 'play x' }); await tick();
    eq(e.commands, ['play x'], 'commands');
  });

  // ---------------- B2: fuzzy wake positives
  for (const [text, want] of [
    ['irish play x', ['play x']],
    ['i wish play x', ['play x']],
    ['eye ris play x', ['play x']],
    ['hey iris play x', ['play x']],
    ['eris play x', ['play x']],
    ['airis play x', ['play x']]
  ]) {
    await test(`positive "${text}" -> ${JSON.stringify(want)}`, async () => {
      const e = makeEnv();
      e.say(text); await tick();
      eq(e.commands, want, 'commands');
    });
  }
  for (const text of ['eris', 'ayris', 'airis']) {
    await test(`positive bare "${text}" wakes`, async () => {
      const e = makeEnv();
      e.say(text); await tick();
      ok(e.wakes() >= 1, 'no wake');
      eq(e.commands, [], 'commands');
      e.say('play believer'); await tick();
      eq(e.commands, ['play believer'], 'follow-up command');
    });
  }

  // ---------------- "Iris" in the middle of a sentence. On-device recognition writes the singing in
  // front of it, and "I love Irish music so much" ran as a command (SEBAS baseline, 2026-12-23).
  for (const text of ['i love irish music so much', 'under the falling stars the iris is spreading again']) {
    await test(`"${text}" is not a command, and the next sentence isn't either`, async () => {
      const e = makeEnv();
      e.say(text); await tick();
      eq(e.commands, [], 'commands');
      e.say('what time is dinner'); await tick();
      eq(e.commands, [], 'next sentence');
    });
  }
  for (const [text, want] of [
    ['hold me close under the falling stars iris pause', 'pause'],
    ['we will never iris play believer', 'play believer'],
    ['we will never iris next song', 'next song'],
    ['we will never iris next song falling stars', 'next song'],
    ['hold iris next songs', 'next']
  ]) {
    await test(`"${text}" -> "${want}"`, async () => {
      const e = makeEnv();
      e.say(text); await tick();
      eq(e.commands, [want], 'commands');
    });
  }
  await test('singing, then a bare "Iris", then the command', async () => {
    const e = makeEnv();
    e.say('under the falling stars iris'); await tick();
    e.say('kesariya'); await tick();
    eq(e.commands, ['kesariya'], 'commands');
  });

  // ---------------- real voice test of PR 6 (2026-12-23)
  await test('heard "i iris pause" while speaking, final only "iris" -> "pause"', async () => {
    const e = makeEnv();
    e.say('i iris pause', { final: 'iris' }); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('"iris", then "pause" shown but Chrome never finishes it -> pause, once (SEBAS, 2026-12-23)', async () => {
    const e = makeEnv();
    e.say('iris'); await tick(); e.advance(1500);
    const old = e.rec();
    old.stop = () => {}; // no final and no end, as the on-device recognizer did
    e.say('pause pause', { noFinal: true }); e.advance(4000); await tick();
    eq(e.commands, ['pause'], 'commands');
    if (old.onresult) old._emit(1, ['pause'], true); // a late final
    e.advance(1000); await tick();
    eq(e.commands, ['pause'], 'after a late final');
    ok(e.rec() !== old && e.rec().running, 'no new recognizer');
  });
  await test('a final that comes 0.5 s after closing is used, the recognizer is kept', async () => {
    const e = makeEnv();
    const r = e.rec();
    r.stop = () => {};
    e.say('iris play kesari', { noFinal: true, at: 0 }); e.advance(1500);
    r._emit(0, ['iris play kesariya'], true); await tick(); e.advance(2000); await tick();
    eq(e.commands, ['play kesariya'], 'commands');
    ok(e.rec() === r, 'replaced');
  });
  await test('heard "iris kesariya" while speaking, final only "iris" -> keeps listening', async () => {
    const e = makeEnv();
    e.say('iris kesariya', { final: 'iris' }); await tick();
    eq(e.commands, [], 'commands');
    eq(e.lastPhase().phase, 'listening', 'phase');
  });
  await test('"a iris", voice at 3 s without words: the window stays open for the new recognizer', async () => {
    const e = makeEnv();
    e.say('a iris'); await tick();
    e.advance(3000); e.talk(); e.advance(4500);
    eq(e.recs.length, 2, 'recognizers');
    e.advance(3000);
    eq(e.lastPhase().phase, 'listening', 'phase');
    e.setIdx(0); e.say('pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('"a iris ganaroko" is a command for Iris; "a irish pub" and "i saw a iris" are not', async () => {
    const e = makeEnv();
    e.say('a iris pause'); await tick();
    eq(e.commands, ['pause'], 'pause');
    const f = makeEnv();
    f.say('a iris ganaroko'); await tick();
    eq(f.commands, ['ganaroko'], 'ganaroko');
    const g = makeEnv();
    g.say('a irish pub'); g.say('i saw a iris there'); await tick();
    eq(g.commands, [], 'talk');
  });
  await test('the final text comes at once when the utterance is closed -> one command, no error later', async () => {
    const e = makeEnv();
    e.say('iris play believer', { noFinal: true }); e.advance(8000); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('"eres" is "Iris"', async () => {
    const e = makeEnv();
    e.say('eres pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });

  // ---------------- on-device recognition
  await test('on-device speech installed -> used, and told to expect "Iris"', async () => {
    const e = makeEnv({ speech: { status: 'available' } });
    await tick(); e.advance(500);
    ok(e.rec().processLocally === true, 'not on-device');
    ok(e.rec().phrases.some((p) => p.phrase === 'iris'), 'no phrases');
    ok(e.rec().running, 'not running');
    e.say('iris pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('on-device speech not installed -> online, nothing is downloaded by itself', async () => {
    const speech = { status: 'downloadable', installs: true };
    const e = makeEnv({ speech });
    await tick(); e.advance(500);
    eq(e.rec().processLocally, undefined, 'processLocally');
    eq(speech.status, 'downloadable', 'status');
    eq(await e.VC.localSpeech(), 'downloadable', 'localSpeech()');
  });
  await test('downloadSpeech() switches to on-device; a failed download stays online', async () => {
    const e = makeEnv({ speech: { status: 'downloadable', installs: true } });
    await tick(); e.advance(500);
    eq(await e.VC.downloadSpeech(), true, 'result'); e.advance(500);
    ok(e.rec().processLocally === true && e.rec().running, 'not on-device');
    const f = makeEnv({ speech: { status: 'downloadable', installs: false } });
    await tick(); f.advance(500);
    eq(await f.VC.downloadSpeech(), false, 'failed result'); f.advance(500);
    eq(f.rec().processLocally, undefined, 'processLocally after failure');
    ok(f.rec().running, 'not running after failure');
  });
  await test('on-device speech fails -> back to online', async () => {
    const e = makeEnv({ speech: { status: 'available' } });
    await tick(); e.advance(500);
    const r = e.rec();
    r.onerror({ error: 'language-not-supported' }); r._end(); e.advance(1000);
    eq(e.rec().processLocally, undefined, 'processLocally');
    ok(e.rec().running, 'not running');
  });
  await test('on-device speech aborts again and again (damaged download) -> back to online', async () => {
    const e = makeEnv({ speech: { status: 'available' } });
    await tick(); e.advance(500);
    for (let i = 0; i < 3; i++) { const r = e.rec(); r.onerror({ error: 'aborted' }); if (r.running) r._end(); e.advance(600); }
    eq(e.rec().processLocally, undefined, 'processLocally');
    ok(e.rec().running, 'not running');
  });
  await test('on-device: aborts with words in between are normal', async () => {
    const e = makeEnv({ speech: { status: 'available' } });
    await tick(); e.advance(500);
    for (let i = 0; i < 5; i++) { const r = e.rec(); e.setIdx(0); e.say('hello there'); r.onerror({ error: 'aborted' }); r._end(); e.advance(600); }
    ok(e.rec().processLocally === true, 'left on-device');
  });
  await test('flag localSpeech off -> online', async () => {
    const e = makeEnv({ speech: { status: 'available' }, flags: { localSpeech: false } });
    await tick(); e.advance(500);
    eq(e.rec().processLocally, undefined, 'processLocally');
  });
  await test('muted while Chrome answers about on-device speech -> stays muted', async () => {
    const e = makeEnv({ speech: { status: 'available' } });
    e.VC.stop(); await tick(); e.advance(1000);
    ok(!e.recs.some((r) => r.running), 'a recognizer is running');
  });

  // ---------------- the online recognizer beside the on-device one
  const both = async (flags) => {
    const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const e = makeEnv({ speech: { status: 'available' }, flags, context: true, getUserMedia: async () => ({ getAudioTracks: () => [track] }) });
    for (let i = 0; i < 6; i++) { await tick(); e.advance(300); }
    const last = (test) => e.recs.filter((r) => r.running && test(r)).pop();
    e.main = () => last((r) => r.processLocally);
    e.ear = () => last((r) => !r.processLocally);
    e.hear = (r, words, fin = true) => r._emit(r.results.filter((x) => x && x.isFinal).length, [].concat(words), fin);
    return e;
  };
  await test('both recognizers run on the same track', async () => {
    const e = await both();
    ok(e.main() && e.ear(), 'one is missing');
    ok(e.main().track && e.main().track === e.ear().track, 'track');
  });
  await test('flag secondEar off -> only on-device', async () => {
    const e = await both({ secondEar: false });
    ok(e.main() && !e.ear(), 'online one runs');
  });
  await test('"play case area" on-device, "iris play kesariya" online -> kesariya, once', async () => {
    const e = await both();
    e.hear(e.main(), 'iris play', false); e.hear(e.ear(), 'iris play', false); e.advance(500);
    e.hear(e.main(), 'iris play case area'); await tick();
    eq(e.commands, [], 'ran before the online words');
    e.advance(600); e.hear(e.ear(), 'iris play kesariya'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['play kesariya'], 'commands');
  });
  await test('online first -> runs at once, the on-device final is not a second command', async () => {
    const e = await both();
    e.hear(e.main(), 'iris', false); e.hear(e.ear(), 'iris', false); e.advance(500);
    e.hear(e.ear(), 'iris play kesariya'); await tick(); e.advance(300);
    e.hear(e.main(), 'iris play case area'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['play kesariya'], 'commands');
  });
  // What Chrome wrote for the user's own recordings (replay on SEBAS, 2026-12-23).
  await test('real voice: "Iris" ... "Pause", only the Hindi recognizer reacts ("कैसे") -> pause', async () => {
    for (const heard of [['कैसे', 'कॉल्स'], ['कैसे', 'पॉज'], ['कैसे', 'कॉल']]) {
      const e = await both();
      e.hear(e.main(), 'iris'); e.hear(e.ear(), 'इरिस'); e.advance(2000);
      e.hear(e.ear(), 'का', false); e.advance(300); e.hear(e.ear(), heard); await tick(); e.advance(3000); await tick();
      eq(e.commands, ['pause'], heard.join(' / '));
    }
  });
  await test('real voice: Hindi names come from the Hindi recognizer, the English spelling is the other reading', async () => {
    for (const [device, hindi, want] of [
      ['a iris play quesaria', 'इरिस प्ले केसरिया', 'play kesariya'],
      ['ires play tu mío', 'प्ले तुम ही हो', 'play tum hi ho'],
      ['iris play tu mijo', 'इरिस प्ले तुम ही हो', 'play tum hi ho'],
      ['iris play believer', 'इरिस प्ले बिलीवर', 'play bilivar']
    ]) {
      const e = await both();
      e.hear(e.main(), device); await tick(); e.advance(600); e.hear(e.ear(), hindi); await tick(); e.advance(3000); await tick();
      eq(e.commands, [want], device);
      ok(e.alts[0][0].startsWith('play'), 'the on-device words are not the first other reading');
    }
  });
  await test('real voice: the Hindi recognizer is first with a song -> the on-device words go along', async () => {
    const e = await both();
    e.hear(e.main(), 'iris play believer', false); e.hear(e.ear(), 'इरिस प्ले बिलीवर'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['play bilivar'], 'commands');
    ok(e.alts[0].includes('play believer'), 'no "believer" in ' + JSON.stringify(e.alts[0]));
  });
  await test('real voice: gaana roko', async () => {
    for (const [device, hindi] of [['a iris canaroco', null], ['ires', 'इरिस गाना रोको'], ['a iris gana rupo', null], ['iris donna roku', null]]) {
      const e = await both();
      e.hear(e.main(), device); if (hindi) e.hear(e.ear(), hindi); await tick(); e.advance(3000); await tick();
      eq(e.commands.length, 1, device);
      const meant = e.meant(e.commands[0]);
      eq(meant, 'pause', device);
    }
  });
  await test('real voice: on-device shows "pause pause", Hindi is first with "कैसे" -> "pause", once', async () => {
    const e = await both();
    e.hear(e.main(), 'a iris'); e.advance(2000);
    e.hear(e.main(), 'pause pause', false); e.hear(e.ear(), ['कैसे', 'कॉल्स']); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('real voice: a command Hindi ran does not swallow the next one on-device', async () => {
    const e = await both();
    const old = e.main();
    e.hear(old, 'iris next', false); e.hear(e.ear(), 'इरिस नेक्स्ट'); await tick(); eq(e.commands, ['next'], 'first');
    e.advance(3000); await tick();
    if (e.main() === old) e.hear(old, 'iris next iris pause'); else e.hear(e.main(), 'iris pause');
    await tick(); e.advance(3000); await tick();
    eq(e.commands, ['next', 'pause'], 'commands');
    ok(e.main() && e.main().processLocally && e.ear(), 'one of the two stopped');
  });
  await test('real voice: "इरिस" with "इरिस आई" as a lower reading is only "Iris"; "इरिस पॉज" there is pause', async () => {
    const e = await both();
    e.hear(e.main(), 'a iris', false); e.hear(e.ear(), ['इरिस', 'आई', 'इरिस आई']); await tick(); e.advance(1500);
    eq(e.commands, [], 'early');
    const f = await both();
    f.hear(f.ear(), ['इरिस', 'इरिस पॉज']); await tick();
    eq(f.commands, ['pause'], 'commands');
  });
  await test('real voice: "चन्ना मेरेया" online, "play chanda iris" on-device -> play channa mereya', async () => {
    const e = await both();
    e.hear(e.main(), 'iris', false); e.advance(300); e.hear(e.main(), 'iris play', false); e.advance(300);
    e.hear(e.ear(), 'चन्ना मेरेया'); e.hear(e.main(), 'iris play chanda iris'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['play channa mereya'], 'commands');
  });
  await test('the online session is renewed although the on-device one restarts all the time', async () => {
    const e = await both();
    const first = e.ear();
    for (let i = 0; i < 6; i++) { e.main()._end(); e.advance(6000); await tick(); }
    ok(e.ear() && e.ear() !== first, 'one session for 36 s');
  });
  await test('the online session ended by itself after a command -> its first words still count', async () => {
    const e = await both();
    e.hear(e.main(), 'iris pause'); e.hear(e.ear(), 'इरिस पॉज'); await tick(); e.advance(4000); await tick();
    e.ear()._end(); e.advance(7000); await tick();
    e.hear(e.main(), 'iris play case area'); await tick(); e.advance(600); e.hear(e.ear(), 'इरिस प्ले केसरिया'); await tick(); e.advance(4000); await tick();
    eq(e.commands, ['pause', 'play kesariya'], 'commands');
  });
  await test('slow microphone at page load -> both recognizers still get its track', async () => {
    const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    let open;
    const asked = new Promise((r) => { open = r; });
    const e = makeEnv({ speech: { status: 'available' }, context: true, getUserMedia: () => asked.then(() => ({ getAudioTracks: () => [track] })) });
    await tick(); e.advance(2000); await tick();
    ok(!e.recs.some((r) => r.running), 'started without the track');
    open(); for (let i = 0; i < 4; i++) { await tick(); e.advance(300); }
    const running = e.recs.filter((r) => r.running);
    eq(running.length, 2, 'recognizers');
    ok(running.every((r) => r.track === track), 'one has no track');
  });
  await test('online words that come late do not run the command again; a new command still runs', async () => {
    for (const lag of [800, 1700, 4000]) {
      const e = await both();
      e.hear(e.main(), 'iris next'); await tick(); e.advance(lag); await tick();
      e.hear(e.ear(), 'इरिस', false); e.hear(e.ear(), 'इरिस नेक्स्ट'); await tick(); e.advance(3000); await tick();
      eq(e.commands, ['next'], `${lag} ms late`);
      eq(e.wakes(), 0, `woke again, ${lag} ms late`);
    }
    const f = await both();
    f.hear(f.main(), 'iris next'); await tick(); f.advance(1700); f.hear(f.ear(), 'इरिस'); f.advance(200); f.hear(f.ear(), 'नेक्स्ट'); await tick();
    eq(f.commands, ['next'], 'late in two parts');
    const g = await both();
    g.hear(g.main(), 'iris next'); await tick(); g.advance(1700); g.hear(g.ear(), 'इरिस पॉज'); await tick();
    eq(g.commands, ['next', 'pause'], 'another command');
    const h = await both();
    h.hear(h.main(), 'iris next'); h.hear(h.ear(), 'इरिस नेक्स्ट'); await tick(); h.advance(2500); await tick();
    h.hear(h.ear(), 'इरिस नेक्स्ट'); await tick();
    eq(h.commands, ['next', 'next'], 'said twice');
  });
  await test('"इरिस पॉज पॉज", only online -> pause, not a song search', async () => {
    const e = await both();
    e.hear(e.ear(), 'इरिस पॉज पॉज'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('ordinary talk: "... by vision iris" for a moment does not wake; "add iris" does', async () => {
    const e = await both();
    for (const t of ['blood screening kit marketed by', 'blood screening kit marketed by vision iris', 'blood screening kit marketed by vision rx private']) { e.hear(e.main(), t, false); e.advance(250); }
    e.hear(e.main(), 'land screening kit marketed by vision rx private limited'); await tick(); e.advance(3000); await tick();
    eq([e.wakes(), e.commands], [0, []], 'wakes, commands');
    e.hear(e.main(), 'whatever iris', false); eq(e.wakes(), 0, '"whatever iris"');
    for (const t of ['add iris', 'it is iris', 'tire iris']) { const f = await both(); f.hear(f.main(), t, false); eq(f.wakes(), 1, t); }
  });
  await test('ordinary talk: the Hindi recognizer sends "Irish" as a result of its own -> no wake, nothing runs', async () => {
    const e = await both();
    e.hear(e.main(), 'she is from paris but her family', false);
    const r = e.ear();
    r._emit(0, ['शी इस फ्रॉम पेरिस बट हेर फैमिली इस'], false); r._emit(1, ['आइरिश'], false);
    e.advance(300); e.hear(e.main(), 'she is from paris but her family is irish'); await tick(); e.advance(4000); await tick();
    eq([e.wakes(), e.commands], [0, []], 'wakes, commands');
  });
  await test('the Hindi recognizer wakes during a sentence on-device -> that sentence is not the command, the next one is', async () => {
    const e = await both();
    e.hear(e.main(), 'she is from paris', false); e.hear(e.ear(), 'आइरिस', false); e.advance(300);
    e.hear(e.main(), 'she is from paris but her family is tired'); await tick(); e.advance(3000); await tick();
    eq(e.commands, [], 'ran the talk');
    eq(e.lastPhase().phase, 'idle', 'phase');
    e.advance(2000); e.hear(e.ear(), 'आइरिस', false); e.hear(e.main(), 'add', false); e.hear(e.main(), 'add'); e.advance(1500);
    e.hear(e.main(), 'pause'); await tick();
    eq(e.commands, ['pause'], 'the real one');
  });
  await test('the log says which words woke her', async () => {
    const e = await both();
    e.hear(e.main(), 'a iris', false);
    ok(e.logs.some((l) => l.includes('Woke on "a iris"')), 'not logged');
  });
  await test('real voice, second replay: "Iris" written as something else, or lost', async () => {
    for (const [device, hindi, want] of [
      ['rs pause pause', null, 'pause'],
      [null, 'आईएस पोज', 'pause'],
      [null, 'वायरस कैसे', 'pause'],
      [null, 'इरिस कॉल्स', 'pause'],
      [null, 'पाइरेट्स प्ले चन्ना मेरेया', 'play channa mereya'],
      [null, 'वायरस प्ले चन्ना मेरेया', 'play channa mereya'],
      ['ires play tu mío', 'अरे प्ले तुम ही हो', 'play tum hi ho']
    ]) {
      const e = await both();
      if (device) e.hear(e.main(), device); if (hindi) e.hear(e.ear(), hindi);
      await tick(); e.advance(3000); await tick();
      eq(e.commands, [want], `${device} | ${hindi}`);
    }
  });
  await test('real voice: "iris gana" while speaking, "gana rupo" in the final -> pause', async () => {
    for (const final of ['gana rupo', 'donna roku']) {
      const e = await both();
      e.hear(e.main(), 'iris', false); e.advance(300); e.hear(e.main(), 'iris ghana', false); e.advance(300);
      e.hear(e.main(), final); await tick(); e.advance(3000); await tick();
      eq(e.commands.map(e.meant), ['pause'], final);
    }
  });
  await test('real voice: Hindi "केसरिया" is done long before the on-device "click iris area" -> kesariya', async () => {
    const e = await both();
    e.hear(e.main(), 'add iris', false); e.hear(e.main(), 'iris'); e.advance(300);
    e.hear(e.ear(), 'केसरिया'); e.advance(2500);
    e.hear(e.main(), 'click is area'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['kesariya'], 'commands');
  });
  await test('"virus", "Paris" and "RS" without a clear command do not wake', async () => {
    const e = await both();
    for (const t of ['वायरस', 'वायरस से बचो', 'आरएस']) { e.hear(e.ear(), t); await tick(); e.advance(2500); await tick(); }
    for (const t of ['paris', 'paris is lovely', 'rs five hundred']) { e.hear(e.main(), t); await tick(); e.advance(2500); await tick(); }
    eq([e.commands, e.wakes()], [[], 0], 'commands, wakes');
  });
  await test('ordinary Hindi talk runs nothing', async () => {
    const e = await both();
    for (const t of ['कैसे', 'कैसे हो यार', 'गाना रोको', 'नेक्स्ट', 'वो गाना कॉल पर सुना था']) { e.hear(e.ear(), t); await tick(); e.advance(3000); await tick(); }
    eq(e.commands, [], 'commands');
  });
  await test('"iris", then "gunnaroko" on-device and "gaana roko" online -> gaana roko', async () => {
    const e = await both();
    e.hear(e.main(), 'iris'); e.hear(e.ear(), 'eyes'); e.advance(2000);
    e.hear(e.main(), 'gunnaroko', false); e.hear(e.ear(), 'gaana', false); e.advance(500);
    e.hear(e.main(), 'gunnaroko'); await tick();
    e.advance(500); e.hear(e.ear(), 'gaana roko'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['gunnaroko'], 'once, and app.js takes it as pause');
  });
  await test('online hears "kesariya" without "Iris", on-device "case area" -> kesariya', async () => {
    const e = await both();
    e.hear(e.main(), 'iris'); e.advance(2500);
    e.hear(e.main(), 'case area'); e.hear(e.ear(), 'kesariya'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['kesariya'], 'commands');
  });
  for (const [good, singing] of [
    ['play believer', 'hold me close under the falling stars'],
    ['play believer', 'hold me close under the falling stars we will virus play believer'],
    ['play kesariya', 'tum hi ho ab tum hi ho']
  ]) {
    await test(`online hears singing ("${singing}"), on-device "${good}" -> the on-device words (SEBAS, 2026-12-23)`, async () => {
      const e = await both();
      e.hear(e.main(), 'iris ' + good); e.hear(e.ear(), singing); await tick(); e.advance(3000); await tick();
      eq(e.commands, [good], 'commands');
    });
  }
  await test('"pause pause" -> pause, "next next" -> next once, "play bye bye bye" is a song', async () => {
    const e = await both();
    e.hear(e.main(), 'iris pause pause'); await tick(); e.advance(4000);
    e.hear(e.main(), 'iris next next'); await tick(); e.advance(4000);
    e.hear(e.main(), 'iris play bye bye bye'); await tick(); e.advance(3000); await tick();
    eq(e.commands, ['pause', 'next', 'play bye bye bye'], 'commands');
  });
  await test('the online recognizer is silent -> on-device words run after 2 s', async () => {
    const e = await both();
    e.hear(e.main(), 'iris play believer'); await tick(); e.advance(1900); eq(e.commands, [], 'early');
    e.advance(200); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('"next" heard by both skips once; saying it again later skips again', async () => {
    const e = await both();
    e.hear(e.main(), 'iris next'); await tick(); eq(e.commands, ['next'], 'at once');
    e.advance(700); e.hear(e.ear(), 'iris next', false); e.advance(200); e.hear(e.ear(), 'iris next'); await tick();
    eq(e.commands, ['next'], 'twice');
    e.advance(4000); e.hear(e.main(), 'iris next'); await tick();
    eq(e.commands, ['next', 'next'], 'second time');
  });
  await test('on-device hears "iris" and no command, online hears "pause" -> pause', async () => {
    const e = await both();
    e.hear(e.main(), 'a iris'); e.advance(2500);
    e.hear(e.ear(), 'pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('on-device misses "Iris", online has it -> runs', async () => {
    const e = await both();
    e.hear(e.main(), 'harris paws'); e.hear(e.ear(), 'iris pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('ordinary talk in both recognizers runs nothing', async () => {
    const e = await both();
    for (const t of ['i love irish music so much', 'can you pause the movie for a second', 'what time is dinner']) {
      e.hear(e.main(), t); e.hear(e.ear(), t); await tick(); e.advance(3000); await tick();
    }
    eq(e.commands, [], 'commands');
  });
  await test('the online session is renewed when nobody speaks, not during a command', async () => {
    const e = await both();
    const first = e.ear();
    e.advance(16000); e.hear(e.main(), 'iris'); e.advance(5000);
    ok(e.ear() === first, 'renewed while listening');
    e.advance(8000);
    ok(e.ear() && e.ear() !== first, 'not renewed');
  });
  await test('muting stops both and drops a waiting song', async () => {
    const e = await both();
    e.hear(e.main(), 'iris play believer'); await tick();
    e.VC.stop(); e.advance(30000); await tick();
    ok(!e.recs.some((r) => r.running), 'still running');
    eq(e.commands, [], 'commands');
  });
  await test('online recognizer fails (offline) -> on-device carries on, retry after 8 s', async () => {
    const e = await both();
    const r = e.ear();
    r.onerror({ error: 'network' }); r._end(); e.advance(1000);
    ok(!e.ear(), 'retried at once');
    e.hear(e.main(), 'iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
    e.advance(9000); ok(e.ear(), 'no retry');
  });

  // ---------------- B2: negatives must NOT wake (interim or final)
  for (const text of ['this is a song', 'it is', 'it was', 'i miss you', 'i risk it all', 'a risk', 'kris kross', 'hi there',
    'i wish you were here', 'tris play x', 'idris play x']) {
    await test(`negative "${text}" does not wake`, async () => {
      const e = makeEnv();
      e.say(text); await tick();
      eq(e.wakes(), 0, 'wake events');
      eq(e.commands, [], 'commands');
      ok(!e.phases().includes('listening'), 'entered listening');
    });
  }
  await test('fuzzy bare wake does not turn the rest of the same sentence into a command ("eris is a goddess")', async () => {
    const e = makeEnv();
    e.say('eris is a goddess'); await tick();
    eq(e.commands, [], 'commands');
  });
  await test('fuzzyWake flag off -> "eris play x" does not wake, "iris play x" still does', async () => {
    const e = makeEnv({ flags: { fuzzyWake: false } });
    e.say('eris play x'); await tick();
    eq(e.commands, [], 'fuzzy off');
    e.say('iris play x'); await tick();
    eq(e.commands, ['play x'], 'exact still works');
  });

  // ---------------- follow-up containing the song "Iris"
  await test('"iris", then follow-up "play iris" -> ["play iris"]', async () => {
    const e = makeEnv();
    e.say('iris');
    e.say('play iris'); await tick();
    eq(e.commands, ['play iris'], 'commands');
  });
  await test('follow-up window still expires: "iris", 9 s, "play believer" -> nothing', async () => {
    const e = makeEnv();
    e.say('iris');
    e.advance(9000);
    e.say('play believer'); await tick();
    eq(e.commands, [], 'commands');
  });

  // ---------------- B3: misses are logged; near-misses surface
  await test('misses are logged to AkonDebug, near-misses emit iris:near-miss', async () => {
    const e = makeEnv();
    e.say('hello there');
    ok(e.logs.some((l) => /hello there/.test(l)), 'miss not logged');
    e.advance(3000);
    e.say('eris plays x');
    ok(e.events.some((ev) => ev.name === 'iris:near-miss'), 'no near-miss event');
  });

  // ---------------- B6: mic resilience
  await test('one audio-capture error -> recovers via backoff', async () => {
    const e = makeEnv();
    const before = e.stats.start;
    e.rec().onerror({ error: 'audio-capture' });
    e.rec().abort();
    e.advance(20000);
    ok(e.stats.start > before, 'did not retry start()');
    ok(e.VC.isEnabled(), 'mic disabled after one audio-capture error');
    ok(e.rec().running, 'recognizer not running again');
    e.say('iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands after recovery');
  });
  await test('audio-capture followed by a late audiostart from the dead session still recovers', async () => {
    const e = makeEnv();
    e.rec().onerror({ error: 'audio-capture' });
    e.rec().onaudiostart();          // stale event from the session that just failed
    e.rec().abort();
    e.advance(20000);
    ok(e.VC.isEnabled(), 'mic stayed off');
    ok(e.rec().running, 'recognizer not running again');
    eq(e.lastPhase().phase, 'idle', 'phase');
  });
  await test('the debug log says why nothing is heard, once each until words arrive', async () => {
    const e = makeEnv();
    const count = (t) => e.logs.filter((l) => l.includes(t)).length;
    for (let i = 0; i < 3; i++) {
      e.rec().onspeechstart();
      e.rec().onerror({ error: 'no-speech' });
      e.rec().onerror({ error: 'network' });
    }
    eq([count('speech detected'), count('Recognizer: no-speech'), count('Recognizer error: network')], [1, 1, 1], 'log lines');
    e.say('hello there');
    e.rec().onerror({ error: 'network' });
    eq(count('Recognizer error: network'), 2, 'logged again after words arrived');
  });
  await test('not-allowed -> stays off, reason "blocked", no restart loop', async () => {
    const e = makeEnv();
    e.rec().onerror({ error: 'not-allowed' });
    e.rec().abort();
    const before = e.stats.start;
    e.advance(60000);
    eq(e.stats.start, before, 'start() calls after not-allowed');
    ok(!e.VC.isEnabled(), 'should be disabled');
    ok(e.VC.isBlocked(), 'should be blocked');
    eq(e.lastPhase(), { phase: 'off', reason: 'blocked' }, 'phase');
  });
  await test('start() throws InvalidStateError while not running -> retried', async () => {
    const e = makeEnv();
    e.stats.throwNext = 'InvalidStateError';
    e.rec().abort();                 // session ends -> restart attempt throws
    e.advance(15000);
    ok(e.rec().running, 'recognizer not running after InvalidStateError');
  });
  await test('2 min silent stall -> watchdog restarts the recognizer', async () => {
    const e = makeEnv();
    const before = e.stats.start;
    e.rec().running = true;          // looks alive, but delivers no events at all
    e.advance(120000); e.advance(1000);
    ok(e.stats.abort > 0 || e.stats.start > before, 'watchdog never kicked the recognizer');
    ok(e.rec().running, 'recognizer not running after watchdog');
    e.say('iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands after watchdog');
  });
  await test('a recognizer stuck for good is replaced, and Iris hears again', async () => {
    const e = makeEnv();
    const stuck = e.rec();
    stuck.abort = () => { e.stats.abort++; };   // never ends: no onend, and start() keeps throwing
    e.advance(60000); e.advance(1000);
    ok(e.rec() !== stuck, 'still using the stuck recognizer');
    ok(e.rec().running, 'the new recognizer is not running');
    e.say('iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
    const starts = e.stats.start;
    stuck.onend && stuck.onend();               // a late event from the old one must change nothing
    e.advance(1000);
    eq(e.stats.start, starts, 'restarts caused by the old recognizer');
  });
  await test('start() that keeps failing after a session ends -> a new recognizer', async () => {
    const e = makeEnv();
    const stuck = e.rec();
    stuck.start = () => { const err = new Error('x'); err.name = 'InvalidStateError'; throw err; };
    stuck.abort();
    e.advance(10000);
    ok(e.rec() !== stuck && e.rec().running, 'not replaced');
  });
  await test('manual mute stops everything (no watchdog restarts while muted)', async () => {
    const e = makeEnv();
    e.VC.stop();
    const before = e.stats.start;
    e.advance(180000);
    eq(e.stats.start, before, 'start() while muted');
    eq(e.lastPhase(), { phase: 'off', reason: 'muted' }, 'phase');
  });

  // ---------------- echo cancelling: our own track instead of the recognizer's microphone
  const fakeMic = () => {
    const m = { tracks: [], asked: [] };
    m.getUserMedia = async (c) => {
      m.asked.push(c);
      const t = { readyState: 'live', stop() { this.readyState = 'ended'; }, getSettings: () => ({ echoCancellation: true }) };
      m.tracks.push(t);
      return { getAudioTracks: () => [t] };
    };
    return m;
  };
  await test('listens through an echo-cancelled track, and keeps it across restarts', async () => {
    const m = fakeMic();
    const e = makeEnv(m);
    await tick(); e.advance(10);
    ok(m.asked[0].audio.echoCancellation === true, 'echoCancellation not asked for');
    ok(e.rec().track === m.tracks[0], 'track not passed to start()');
    e.rec().abort(); e.advance(1000); await tick(); e.advance(10);
    ok(e.rec().running && e.rec().track === m.tracks[0] && m.tracks.length === 1, 'restart did not reuse the track');
    e.say('iris play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('mute lets go of the microphone; unmute asks again', async () => {
    const m = fakeMic();
    const e = makeEnv(m);
    await tick(); e.advance(10);
    e.VC.stop();
    eq(m.tracks[0].readyState, 'ended', 'track after mute');
    e.advance(10); e.VC.start(); await tick(); e.advance(10);
    ok(e.rec().running && e.rec().track === m.tracks[1], 'not listening on a new track');
  });
  await test('muted while the browser is still asking: nothing starts, the track is let go', async () => {
    const m = fakeMic();
    const e = makeEnv(m);
    e.VC.stop();
    await tick(); e.advance(1000);
    eq([e.stats.start, m.tracks[0].readyState], [0, 'ended'], 'starts, track');
  });
  await test('no permission for the track -> the recognizer opens the microphone itself', async () => {
    const e = makeEnv({ getUserMedia: () => Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })) });
    await tick(); e.advance(10);
    ok(e.rec().running && !e.rec().track, 'not started without a track');
  });
  await test('recognizer refuses the track -> carries on with its own microphone, not "blocked"', async () => {
    const m = fakeMic();
    const e = makeEnv(m);
    await tick(); e.advance(10);
    e.rec().onerror({ error: 'service-not-allowed' });
    e.rec().abort(); e.advance(3000); await tick(); e.advance(10);
    ok(e.VC.isEnabled() && e.rec().running && !e.rec().track, 'did not fall back');
    eq(m.tracks[0].readyState, 'ended', 'track');
  });
  await test('microphone unplugged -> the next session gets a new track', async () => {
    const m = fakeMic();
    const e = makeEnv(m);
    await tick(); e.advance(10);
    m.tracks[0].readyState = 'ended';
    e.rec().abort(); e.advance(1000); await tick(); await tick(); e.advance(10);
    ok(e.rec().running && e.rec().track === m.tracks[1], 'no new track');
  });
  await test('flag echoCancel off -> never asks for a track', async () => {
    const m = fakeMic();
    const e = makeEnv(Object.assign(m, { flags: { echoCancel: false } }));
    await tick(); e.advance(10);
    ok(e.rec().running && !m.asked.length, 'asked anyway');
  });

  // ---------------- B8: listenNow / cancelListening
  await test('listenNow() takes the next sentence as the command, no wake word', async () => {
    const e = makeEnv();
    ok(typeof e.VC.listenNow === 'function', 'listenNow missing');
    e.VC.listenNow();
    eq(e.lastPhase().phase, 'listening', 'phase');
    e.say('play believer'); await tick();
    eq(e.commands, ['play believer'], 'commands');
  });
  await test('listenNow(): a leftover "Iris" heard as "rs" is dropped before a clear command', async () => {
    const e = makeEnv();
    e.VC.listenNow();
    e.say('rs play a song from this album'); await tick();
    eq(e.commands, ['play a song from this album'], 'commands');
  });
  await test('listenNow(): a title that merely starts like "Iris" is kept whole', async () => {
    const e = makeEnv();
    e.VC.listenNow();
    e.say('is this love'); await tick();
    eq(e.commands, ['is this love'], 'commands');
  });
  await test('listenNow() while muted turns the mic on', async () => {
    const e = makeEnv();
    e.VC.stop();
    e.VC.listenNow();
    e.advance(10);
    ok(e.VC.isEnabled(), 'not enabled');
    e.say('pause'); await tick();
    eq(e.commands, ['pause'], 'commands');
  });
  await test('cancelListening() closes the window', async () => {
    const e = makeEnv();
    e.VC.listenNow();
    e.VC.cancelListening();
    eq(e.lastPhase().phase, 'idle', 'phase');
    e.say('play believer'); await tick();
    eq(e.commands, [], 'commands');
  });
  await test('listenNow() window lapses after 8 s', async () => {
    const e = makeEnv();
    e.VC.listenNow();
    e.advance(8500);
    eq(e.lastPhase().phase, 'idle', 'phase');
  });

  if (failed) {
    console.log(`\n${failed} VOICE TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('\nALL VOICE TESTS PASSED');
})();
