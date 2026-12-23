/**
 * IrisVoiceLevel — notices that someone started talking over the music.
 *
 * Why: the music used to go down only when Chrome had recognised "Iris", about a second after the
 * first sound, so the command itself ("pause") was still spoken over full volume and came back as
 * "paul" or "falls" (real log, 2026-12-23). voice.js holds an echo-cancelled microphone track, in
 * which the music is mostly gone and a voice stands out. This file only measures how loud that
 * track is, 20 times a second, and sends `iris:voice`; duck.js lowers the music. No sound is kept
 * or sent anywhere. Without that track (older browsers, flag echoCancel off) it does nothing.
 *
 * Flag: earlyDuck.
 */
const IrisVoiceLevel = (() => {
  const EVERY_MS = 50;
  const HISTORY = 120;     // 6 s of levels: what the music leaves behind in the microphone
  const WARM_UP = 40;      // 2 s of music before judging, because a new song is a jump too
  const ABOVE_DB = 8;      // a voice is this much louder than what the music leaves behind
  const QUIET_DB = -50;    // never react to anything quieter
  const HOLD = 3;          // 150 ms in a row: longer than a drum hit
  const REST_MS = 3000;    // after a hit, wait before the next one
  const MISSES = 3;        // this many hits without "Iris" in a row ...
  const BACK_OFF_MS = 60000; // ... and it stops guessing for a minute (a conversation, a film)

  // The judgement on its own, so it can be tested without a microphone.
  function detector() {
    let levels = [];
    let over = 0;
    let quietUntil = 0;
    let hitAt = 0;
    let misses = 0;
    let base = -100;
    return {
      reset() { levels = []; over = 0; },
      // "Iris" is recognised after the dip it caused, so a rest that dip started is taken back.
      heardIris() { misses = 0; quietUntil = Math.min(quietUntil, hitAt + REST_MS); },
      base: () => base,
      talking: () => over === HOLD, // a voice just started, also while resting
      feed(db, now) {
        const ready = levels.length >= WARM_UP;
        // 80th percentile: loud parts of the music count, a second of speech does not.
        if (ready) base = levels.slice().sort((a, b) => a - b)[Math.floor(levels.length * 0.8)];
        levels.push(db);
        if (levels.length > HISTORY) levels.shift();
        over = ready && db > Math.max(base + ABOVE_DB, QUIET_DB) ? over + 1 : 0;
        if (over < HOLD || now < quietUntil) return false;
        hitAt = now;
        misses++; // until heardIris() says otherwise
        quietUntil = now + (misses >= MISSES ? BACK_OFF_MS : REST_MS);
        if (misses >= MISSES) misses = 0;
        return true;
      }
    };
  }

  const d = detector();
  let ctx = null;
  let source = null;
  let timer = null;
  let playing = false;
  let song = null;
  let listening = false;

  const flag = () => {
    const f = window.IRIS_FLAGS || {};
    return Object.prototype.hasOwnProperty.call(f, 'earlyDuck') ? !!f.earlyDuck : true;
  };
  const dlog = (m) => { try { window.AkonDebug && window.AkonDebug.log(m); } catch (e) { /* ignore */ } };

  function close() {
    clearInterval(timer);
    if (source) source.disconnect();
    source = null;
    d.reset();
  }

  function open(track) {
    close();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!track || !Ctx || !flag()) return;
    ctx = ctx || new Ctx();
    const meter = ctx.createAnalyser();
    meter.fftSize = 2048; // about 45 ms of sound
    source = ctx.createMediaStreamSource(new MediaStream([track]));
    source.connect(meter);
    const buf = new Float32Array(meter.fftSize);
    timer = setInterval(() => {
      // Chrome keeps the meter off until the first click or key on the page.
      if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); return; }
      if (!playing || document.hidden) return;
      meter.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const db = 10 * Math.log10(sum / buf.length + 1e-10);
      const hit = d.feed(db, Date.now());
      if (d.talking()) window.dispatchEvent(new CustomEvent('iris:talking')); // voice.js: are words coming?
      if (!hit) return;
      if (listening) d.heardIris(); // "Iris" was already recognised: this is the command, not a miss
      dlog(`Voice over the music (${Math.round(db)} dB, usually ${Math.round(d.base())})`);
      window.dispatchEvent(new CustomEvent('iris:voice'));
    }, EVERY_MS);
  }

  const on = (name, fn) => {
    try {
      window.addEventListener(name, (e) => { try { fn((e && e.detail) || {}); } catch (err) { /* never break voice */ } });
    } catch (e) { /* ignore */ }
  };
  on('iris:mic', ({ track }) => open(track));
  on('akon:wake', () => d.heardIris());
  on('akon:phase', ({ phase }) => { listening = phase === 'listening'; });
  on('akon:state', (st) => {
    const track = st.track_window && st.track_window.current_track;
    const now = !!track && !st.paused;
    const uri = track ? track.uri : null;
    if (now !== playing || uri !== song) d.reset();
    playing = now;
    song = uri;
  });
  on('iris:level', () => d.reset()); // the music itself was just made louder or quieter

  return { detector };
})();
window.IrisVoiceLevel = IrisVoiceLevel;
