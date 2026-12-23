// Run with: npm test  — when frontend/voicelevel.js decides that someone talks over the music.
// Levels are made up; real rooms, speakers and voices are in docs/MANUAL_CHECKS.md.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const listeners = {};
const sent = [];
let level = -55; // dB in the fake microphone
let tick = null;
let now = 0;
const ctx = {
  addEventListener(n, fn) { (listeners[n] = listeners[n] || []).push(fn); },
  dispatchEvent(e) { sent.push(e.type); },
  CustomEvent: class { constructor(type) { this.type = type; } },
  document: { hidden: false },
  Date: { now: () => now },
  setInterval: (fn) => { tick = fn; }, clearInterval() {},
  MediaStream: class {},
  AudioContext: class {
    constructor() { this.state = 'running'; }
    createAnalyser() { return { getFloatTimeDomainData: (b) => b.fill(Math.pow(10, level / 20)) }; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  }
};
const fire = (n, detail) => listeners[n].forEach((fn) => fn({ detail }));
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', 'voicelevel.js'), 'utf8'), ctx);

let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : `FAIL (${got})`}  voice level: ${name}`); };

// Plays levels into a detector, one per 50 ms. -> how often it fired
function room() {
  const d = ctx.IrisVoiceLevel.detector();
  let t = 0;
  const play = (ms, level) => { let n = 0; for (const end = t + ms; t < end; t += 50) if (d.feed(level(t), t)) n++; return n; };
  return { d, play };
}
const music = (t) => -55 + 3 * Math.sin(t / 170) + 2 * Math.sin(t / 37);
const drums = (t) => (t % 500 < 100 ? -38 : music(t));
const voice = () => -35;

{ const r = room(); const n = r.play(60000, music); check('music alone never lowers itself', n === 0, n); }
{ const r = room(); const n = r.play(60000, drums); check('drum hits do not count as a voice', n === 0, n); }
{ const r = room(); r.play(5000, music); const n = r.play(200, voice); check('a voice is noticed within 200 ms', n === 1, n); }
{ const r = room(); const n = r.play(1500, voice); check('nothing in the first 2 s of a song', n === 0, n); }
{ const r = room(); r.play(5000, () => -90); const n = r.play(1000, () => -60); check('very quiet sounds are ignored', n === 0, n); }
{
  const r = room();
  let n = 0;
  for (let i = 0; i < 8; i++) { r.play(5000, music); n += r.play(1000, voice); }
  check('a conversation without "Iris": three dips, then it leaves the music alone', n === 3, n);
}
{
  const r = room();
  let n = 0;
  for (let i = 0; i < 8; i++) { r.play(5000, music); n += r.play(1000, voice); r.d.heardIris(); }
  check('every "Iris" keeps it working', n === 8, n);
}
{
  // Two voices without "Iris", then a third that was "Iris": it must not start the minute of rest.
  const r = room();
  let n = 0;
  for (let i = 0; i < 6; i++) { r.play(5000, music); n += r.play(1000, voice); if (i >= 2) r.d.heardIris(); }
  check('"Iris" on the third dip keeps it working', n === 6, n);
}
{
  // Real log, 2026-12-23: "Iris" was recognised, then "pause" said twice while it listened, and the
  // next try found early lowering switched off for a minute.
  const run = (ms, db) => { level = db; for (const end = now + ms; now < end; now += 50) tick(); };
  const count = (n) => sent.filter((x) => x === n).length;
  fire('iris:mic', { track: {} });
  fire('akon:state', { paused: false, track_window: { current_track: { uri: 'a' } } });
  run(5000, -55); run(500, -30);
  fire('akon:wake'); fire('akon:phase', { phase: 'listening' });
  for (let i = 0; i < 3; i++) { run(4000, -55); run(500, -30); }
  fire('akon:phase', { phase: 'idle' });
  run(4000, -55); run(500, -30);
  check('voices while Iris already listens are not misses', count('iris:voice') === 5, count('iris:voice'));
  const before = count('iris:talking');
  run(1000, -55); run(500, -30); // still resting after the last hit
  check('a voice is reported while lowering rests', count('iris:talking') === before + 1, count('iris:talking') - before);
}
console.log(failed ? `\n${failed} VOICE LEVEL TEST(S) FAILED` : '\nALL VOICE LEVEL TESTS PASSED');
process.exit(failed ? 1 : 0);
