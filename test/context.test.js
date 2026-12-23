// Run with: npm test — Phase 4 context rules: shared/intent.js parses, frontend/context.js
// plans, against FIXED session states (no SDK, no Spotify). Proves what Iris would do
// with "that", "this", "uska" and with a reply to its own question. It does not prove
// the real player follows (docs/MANUAL_CHECKS.md, Phase 4).
'use strict';
const { extractIntent } = require('../shared/intent');
const C = require('../frontend/context');

const NOW = {
  uri: 'spotify:track:believer', name: 'Believer', albumUri: 'spotify:album:evolve',
  artistUri: 'spotify:artist:imaginedragons', artistName: 'Imagine Dragons', contextUri: 'spotify:playlist:gym'
};
const OPTS = [
  { uri: 'spotify:track:o1', name: 'Option One', artists: ['A'] },
  { uri: 'spotify:track:o2', name: 'Option Two', artists: ['B'] },
  { uri: 'spotify:track:o3', name: 'Option Three', artists: ['C'] }
];
const PLAYING = { now: NOW, options: [], current: -1 };
const CHOOSING = { now: NOW, options: OPTS, current: 0 };
const EMPTY = { now: null, options: [], current: -1 };

// [utterance, session, expected]. expected: do + (uri | ask regex | request fields).
// `id` marks dataset rows (evaluation/iris_queries.csv), the rest are new phrasings.
const cases = [
  // --- replay / current track
  ['IRIS-089', 'Play that one again', PLAYING, { do: 'play', uri: NOW.uri }],
  ['IRIS-090', 'Wahi gaana dobara laga', PLAYING, { do: 'play', uri: NOW.uri }],
  ['IRIS-169', 'Play that again, please', PLAYING, { do: 'play', uri: NOW.uri }],
  ['', 'play that again', EMPTY, { do: 'ask', ask: /Nothing has played yet/ }],
  // --- album / playlist / artist of what is playing
  ['IRIS-100', 'Play a song from this album', PLAYING, { do: 'play', uri: NOW.albumUri }],
  ['', 'play a song from this album', EMPTY, { do: 'ask', ask: /Which album/ }],
  ['IRIS-218', 'Now play more songs by that artist', PLAYING, { do: 'play', uri: NOW.artistUri }],
  ['IRIS-170', 'Wahi artist ka ek aur gaana laga do', PLAYING, { do: 'play', uri: NOW.artistUri }],
  ['', 'isi singer ke aur gaane', PLAYING, { do: 'play', uri: NOW.artistUri }],
  ['', 'more songs by that artist', EMPTY, { do: 'ask', ask: /Which artist/ }],
  ['', 'uska naya gaana chalao', PLAYING, { do: 'play', uri: NOW.artistUri }],
  ['', 'his latest album', PLAYING, { do: 'collection', request: { kind: 'album', artist: 'Imagine Dragons' } }],
  // --- options on screen
  ['IRIS-091', 'Option two select karo', CHOOSING, { type: 'select_option', index: 1 }],
  ['IRIS-092', 'Choose the first one', CHOOSING, { type: 'select_option', index: 0 }],
  ['IRIS-166', 'Haan, pehla wala chala do', CHOOSING, { type: 'select_option', index: 0 }],
  ['IRIS-167', 'Nahi, doosra nahi—teesra wala', CHOOSING, { type: 'select_option', index: 2 }],
  ['IRIS-176', 'Option number four select karna', CHOOSING, { type: 'select_option', index: 3 }],
  ['IRIS-172', 'Haan yehi wala, play it', CHOOSING, { do: 'play', uri: OPTS[0].uri }],
  ['IRIS-179', 'Jo abhi suggest kiya tha, uska second version play karo', CHOOSING, { do: 'play', uri: OPTS[1].uri }],
  ['', 'jo abhi suggest kiya tha wo chalao', CHOOSING, { do: 'ask', ask: /option one, two or three/ }],
  ['', 'jo abhi suggest kiya tha wo chalao', { now: NOW, options: [OPTS[2]], current: 0 }, { do: 'play', uri: OPTS[2].uri }],
  ['', 'jo abhi suggest kiya tha wo chalao', PLAYING, { do: 'ask', ask: /nothing to pick/ }],
  // --- reject
  ['IRIS-093', 'No, not that song', CHOOSING, { type: 'reject' }],
  ['IRIS-094', 'Nahi ye wala nahi', CHOOSING, { type: 'reject' }],
  ['IRIS-177', 'Stop, mujhe ye nahi chahiye', CHOOSING, { type: 'reject' }],
  ['IRIS-171', 'Not this one. Show me another option', CHOOSING, { type: 'reject' }],
  ['IRIS-175', 'Isko hatao aur koi doosra gaana lagao', CHOOSING, { type: 'reject' }],
  // --- similar (Phase 5): the current artist's kind of music, never a search for the words
  ['', 'play more songs like this', PLAYING, { do: 'discover', similarTo: 'Imagine Dragons' }],
  ['', 'play more songs like this', EMPTY, { do: 'ask', ask: /Play something first/ }],
  // --- clarifying questions: ask instead of acting
  ['IRIS-209', 'Play that song by Arijit', PLAYING, { do: 'ask', ask: /Which Arijit song/ }],
  ['IRIS-210', 'Arijit ka woh gaana laga do', PLAYING, { do: 'ask', ask: /Which Arijit song/ }],
  ['IRIS-211', 'Woh movie wala gaana chalao', PLAYING, { do: 'ask', ask: /Which song/ }],
  ['IRIS-212', 'Maximum', PLAYING, { do: 'ask', ask: /volume max/ }],
  ['IRIS-213', 'Play the new one', PLAYING, { do: 'ask', ask: /Which song/ }],
  ['IRIS-214', 'Play that Arijit song from Aashiqui 2', PLAYING, { do: 'ask', ask: /Which Arijit song from Aashiqui 2/ }],
  ['', 'play sad happy songs', PLAYING, { do: 'ask', ask: /sad or happy/ }],
  ['', 'play upbeat but slow songs', PLAYING, { do: 'ask', ask: /upbeat or slow/ }],
  ['', 'sad romantic songs', PLAYING, { notAsk: true }] // a real combination, not a contradiction
];

// Compound utterances (two actions in one sentence) are LLM-fallback candidates (plan,
// decision gate); they are listed so the rate stays honest, not hidden.
const KNOWN_MISS = new Set(['IRIS-171', 'IRIS-175']);

// Multi-turn: Iris asks, the user answers with a bare phrase.
const dialogs = [
  ['Play that song by Arijit', 'kesariya', { intent: 'PLAY_TRACK', query: 'kesariya arijit' }],
  ['Play that Arijit song from Aashiqui 2', 'tum hi ho', { intent: 'PLAY_TRACK', query: 'tum hi ho arijit aashiqui 2' }],
  ['Play that song by Arijit', 'kesariya arijit singh', { intent: 'PLAY_TRACK', query: 'kesariya arijit singh' }],
  ['more songs by that artist', 'lucky ali', { intent: 'PLAY_ARTIST', artist: 'lucky ali' }, EMPTY],
  ['Play that song by Arijit', 'pause', { intent: 'PAUSE' }], // a command always wins
  ['Maximum', 'believer', { intent: 'PLAY_TRACK', query: 'believer', notAnswered: true }] // not a "which" question
];

function check(intent, plan, want) {
  if (want.type) return intent.type === want.type && (want.index === undefined || intent.index === want.index);
  if (want.notAsk) return plan.do !== 'ask';
  if (plan.do !== want.do) return false;
  if (want.uri) return plan.target && plan.target.uri === want.uri;
  if (want.ask) return want.ask.test(plan.message);
  if (want.similarTo) return plan.request && plan.request.similarTo === want.similarTo;
  if (want.request) return Object.keys(want.request).every((k) => plan.request[k] === want.request[k]);
  return true;
}

let fails = 0;
let dataset = 0;
let datasetOk = 0;
for (const [id, text, snap, want] of cases) {
  const intent = extractIntent(text);
  const plan = C.plan(intent, snap);
  const ok = check(intent, plan, want);
  if (id) { dataset++; if (ok) datasetOk++; }
  const known = !ok && KNOWN_MISS.has(id);
  if (!ok && !known) fails++;
  console.log(`${ok ? 'PASS' : known ? 'KNOWN' : 'FAIL'}  ${id || 'new'.padEnd(8)} "${text}" -> ${plan.do}${plan.message ? ` "${plan.message}"` : ''}${plan.target ? ' ' + plan.target.uri : ''}${intent.type === 'select_option' ? ' option ' + (intent.index + 1) : ''}`);
}
for (const [first, reply, want, snap] of dialogs) {
  const p = C.plan(extractIntent(first), snap || PLAYING);
  const awaiting = p.awaiting ? Object.assign({ at: 0 }, p.awaiting) : null;
  const r = C.answer(extractIntent(reply), awaiting, 1000);
  const ok = r.intent === want.intent && (!want.query || r.query === want.query) &&
    (!want.artist || (r.entities && r.entities.artist === want.artist)) && (!want.notAnswered || !r.answered);
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  dialog "${first}" / "${reply}" -> ${r.intent} ${r.query || ''}`);
}
// An old question no longer applies.
{
  const p = C.plan(extractIntent('Play that song by Arijit'), PLAYING);
  const r = C.answer(extractIntent('kesariya'), Object.assign({ at: 0 }, p.awaiting), C.AWAIT_MS + 1);
  const ok = r.query === 'kesariya';
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  an answer after ${C.AWAIT_MS / 1000} s is a fresh request`);
}

// "Previous" across Iris's own plays (Kesariya -> "play Response" -> previous).
{
  const K = { uri: 'spotify:track:kesariya', albumUri: 'spotify:album:brahmastra', name: 'Kesariya' };
  const R = { uri: 'spotify:track:response', albumUri: 'spotify:album:resp', name: 'Response' };
  const R2 = { uri: 'spotify:track:resp2', albumUri: 'spotify:album:resp', name: 'Next on that album' };
  let h = C.remember(C.remember(C.remember([], K), K), R);
  const checks = [
    ['history skips repeats', h.length === 2],
    ['previous on the fresh play goes back to Kesariya', C.backTarget(h, R.uri, R.uri) === h[0]],
    ['after moving inside the new album, Spotify\'s previous', C.backTarget(C.remember(h, R2), R.uri, R2.uri) === null],
    ['nothing before it: Spotify\'s previous', C.backTarget([R], R.uri, R.uri) === null],
    ['no Iris play yet: Spotify\'s previous', C.backTarget(h, null, R.uri) === null],
    // Bug pass 2026-12-22: next, previous, previous went forward again instead of back.
    ['next then previous: another previous goes to Kesariya', C.backTarget(C.remember(C.remember(h, R2), R), R.uri, R.uri).uri === K.uri],
    ['asking for the earlier song again is a new play', C.remember(h, K, true).length === 3]
  ];
  let big = [];
  for (let i = 0; i < 25; i++) big = C.remember(big, { uri: 'spotify:track:' + i });
  checks.push(['history keeps the last ' + C.HISTORY_MAX, big.length === C.HISTORY_MAX && big[0].uri === 'spotify:track:15']);
  for (const [name, ok] of checks) {
    if (!ok) fails++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  back: ${name}`);
  }
}

// Real log 2026-12-23, music at 70%: "Iris, pause" arrived as "irish pose" three times and
// played the song Pose. The second value is what Chrome offered as other readings.
for (const [said, alts, want] of [
  ['pose', ['response', 'respon'], 'pause'],
  ['pose', ['i response'], 'pause'],
  ['ganaroko', [], 'pause'],
  ['canaruko', [], 'pause'],
  ['ghana rocco', [], 'pause'],
  ['kannada', [], 'play_song'],
  ['gunna', [], 'play_song'],
  ['pose', ['i response', 'pause', 'paul'], 'pause'],
  ['i response', [], 'pause'],
  ['falls', ['pauls', "paul's", 'paul'], 'pause'],
  ['paul', ['pose', 'pause'], 'pause'],
  ['play falls', ['pauls', 'paul'], 'play_song'],
  ['falls', ['fall'], 'play_song'],
  ['blinding lights', ['paul'], 'play_song'],
  ['text', ['next'], 'next'],
  ['ganon ko', ['irist janvaron ko', 'gano ko', 'gano ruko'], 'pause'], // real log 2026-12-23, "gaana roko"
  ['play pose', ['pause'], 'play_song'],
  ['kesariya', ['kesari', 'kesariya song'], 'play_song'],
  ['tum hi ho', ['stop'], 'play_song'],
  ['next semester', ['next', 'next semesters'], 'play_song'], // the other reading only lost a word
  ["don't stop", ['stop'], 'play_song'],
  ['i pause', ['pause'], 'pause'],
  ['text it', ['next one'], 'next'],
  ['volume 70', ['pause'], 'volume_set']
]) {
  const got = C.misheard(extractIntent(said), alts.map(extractIntent), alts).type;
  if (got !== want) fails++;
  console.log(`${got === want ? 'PASS' : 'FAIL'}  misheard: "${said}" [${alts.join(', ')}] -> ${got}`);
}

const rate = datasetOk / dataset;
console.log(`\nDataset context + clarify rows resolved with fixtures: ${datasetOk}/${dataset} (${Math.round(rate * 100)}%; Phase 4 exit needs 85%)`);
if (rate < 0.85) fails++;
console.log(fails ? `\n${fails} CONTEXT TEST(S) FAILED` : '\nALL CONTEXT TESTS PASSED');
process.exit(fails ? 1 : 0);
