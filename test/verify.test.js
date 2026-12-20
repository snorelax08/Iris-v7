// Run with: npm test — frontend/verify.js against a scripted FAKE player-state stream.
// Proves the "done only when Spotify's state matches" rules offline; the real SDK's
// timing is checked by hand (docs/MANUAL_CHECKS.md, Phase 3).
'use strict';
const V = require('../frontend/verify');

const st = (uri, patch = {}) => Object.assign({
  paused: false, position: 42000, shuffle: false, repeat_mode: 0, context: { uri: null },
  track_window: { current_track: { uri } }
}, patch);

// A stream of snapshots, one per read(); the last one repeats. Fake clock: 150 ms a read.
async function run(kind, arg, before, stream, timeoutMs = 2000) {
  let i = 0;
  let t = 0;
  const read = async () => stream[Math.min(i++, stream.length - 1)];
  const ok = await V.waitFor(V.expectation(kind, arg, before), read, {
    timeoutMs, everyMs: 150, sleep: async (ms) => { t += ms; }, now: () => t
  });
  return { ok, reads: i };
}

const A = 'spotify:track:a';
const B = 'spotify:track:b';
const snap = (state, volume = 70) => ({ state, volume });

const cases = [
  ['pause confirmed after two stale reads', ['pause', null, st(A), [snap(st(A)), snap(st(A)), snap(st(A, { paused: true }))]], true],
  ['pause never confirmed', ['pause', null, st(A), [snap(st(A))]], false],
  ['resume confirmed', ['resume', null, st(A, { paused: true }), [snap(st(A))]], true],
  ['next: track changed', ['next', null, st(A), [snap(st(A)), snap(st(B, { position: 0 }))]], true],
  ['next: same track is not done', ['next', null, st(A), [snap(st(A, { position: 0 }))]], false],
  ['next: nothing was playing, cannot confirm', ['next', null, null, [snap(st(B))]], false],
  ['previous: went back a track', ['previous', null, st(A), [snap(st(B, { position: 9000 }))]], true],
  ['previous: restarted the same song', ['previous', null, st(A), [snap(st(A, { position: 300 }))]], true],
  ['restart: position back near 0', ['restart', null, st(A), [snap(st(A, { position: 120 }))]], true],
  ['volume within 2%', ['volume', 40, st(A), [snap(st(A), 70), snap(st(A), 39)]], true],
  ['volume wrong level', ['volume', 40, st(A), [snap(st(A), 70)]], false],
  ['shuffle on', ['shuffle', true, st(A), [snap(st(A, { shuffle: true }))]], true],
  ['shuffle off expected, still on', ['shuffle', false, st(A, { shuffle: true }), [snap(st(A, { shuffle: true }))]], false],
  ['repeat track = mode 2', ['repeat', 'track', st(A), [snap(st(A, { repeat_mode: 2 }))]], true],
  ['repeat context = mode 1', ['repeat', 'context', st(A), [snap(st(A, { repeat_mode: 1 }))]], true],
  ['repeat off = mode 0', ['repeat', 'off', st(A, { repeat_mode: 2 }), [snap(st(A, { repeat_mode: 0 }))]], true],
  ['play track: requested uri playing', ['play_track', B, st(A), [snap(st(A)), snap(st(B, { position: 0 }))]], true],
  ['play track: relinked (linked_from)', ['play_track', B, st(A), [snap({ paused: false, position: 0, track_window: { current_track: { uri: 'spotify:track:b2', linked_from: { uri: B } } } })]], true],
  ['play track: wrong song', ['play_track', B, st(A), [snap(st(A))]], false],
  ['play context: album context reported', ['play_context', 'spotify:album:x', st(A), [snap(st(B, { context: { uri: 'spotify:album:x' } }))]], true],
  ['play context: artist, new track started', ['play_context', 'spotify:artist:y', st(A), [snap(st(B))]], true],
  ['play context: nothing changed', ['play_context', 'spotify:artist:y', st(A), [snap(st(A))]], false],
  ['no player state at all', ['pause', null, null, [{ state: null, volume: null }]], false]
];

(async () => {
  let fails = 0;
  for (const [name, [kind, arg, before, stream], want] of cases) {
    const r = await run(kind, arg, before, stream);
    const pass = r.ok === want;
    if (!pass) fails++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name} -> ${r.ok} (${r.reads} reads)`);
  }
  // A failing check stops at the timeout instead of polling forever.
  const t = await run('pause', null, st(A), [snap(st(A))], 1000);
  const bounded = !t.ok && t.reads <= 8;
  if (!bounded) fails++;
  console.log(`${bounded ? 'PASS' : 'FAIL'}  gives up at the timeout (${t.reads} reads in 1 s)`);
  console.log(fails ? `\n${fails} VERIFY TEST(S) FAILED` : '\nALL VERIFY TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
