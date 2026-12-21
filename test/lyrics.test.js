'use strict';
/**
 * Phase 6: lyric lookup, offline. LRCLIB and Spotify are mocked, so these check our
 * rules (span extraction, lyric matching, when to play vs ask), not real search quality.
 * The real-account check is in docs/MANUAL_CHECKS.md.
 */
const fs = require('fs');
const path = require('path');
const { parseCsv } = require('./eval/csv');
const L = require('../backend/music/lyrics');
const { resolveSong } = require('../backend/music/resolver');
const { normalize } = require('../backend/music/text');
const { extractIntent } = require('../shared/intent');

let fails = 0;
const report = (ok, msg) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

// ---------------------------------------------------------------- 1. the lyric span, all dataset rows
const SPAN = {
  'IRIS-041': 'hello from the other side', 'IRIS-043': 'we found love in a hopeless place',
  'IRIS-151': 'i came in like a wrecking ball', 'IRIS-152': 'channa mereya mereya',
  'IRIS-153': 'is this the real life', 'IRIS-155': 'hello darkness my old friend',
  'IRIS-156': 'tera hone laga hoon', 'IRIS-157': 'we dont talk anymore', 'IRIS-159': 'let it be',
  'IRIS-160': 'safar khoobsurat hai', 'IRIS-162': 'dont stop believin', 'IRIS-163': 'dil chahta hai',
  'IRIS-164': 'stand by me', 'IRIS-165': 'teri aankhon', 'IRIS-216': 'tum hi ho',
  // No lyric cue: these are "woh X wala gaana" title searches, left to the normal path.
  'IRIS-042': null, 'IRIS-154': null, 'IRIS-158': null, 'IRIS-161': null
};
const rows = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'evaluation', 'iris_queries.csv'), 'utf8').replace(/^\uFEFF/, ''))
  .filter((r) => r.category === 'lyrics');
for (const r of rows) {
  const got = L.extractLyric(r.query);
  const span = got ? got.lyric : null;
  report(span === SPAN[r.id], `${r.id} "${r.query}" -> ${JSON.stringify(span)}${got && got.from ? ` from "${got.from}"` : ''}`);
}
report(L.extractLyric(rows.find((r) => r.id === 'IRIS-216').query).from === 'aashiqui 2', 'IRIS-216 keeps the film clue "aashiqui 2"');
for (const t of ['play stand by me', 'play hello by adele', 'tum hi ho play karo', 'play the one that goes']) {
  report(L.extractLyric(t) === null, `"${t}" is not a lyric request`);
}

// Owner's request 2026-12-21: "woh konsa gaana tha ..." = "the song that goes ...".
for (const [t, want] of [
  ['woh konsa gaana tha tum paas aaye', 'tum paas aaye'],
  ['Iris, woh kaunsa gaana tha jisme tum paas aaye aata hai', 'tum paas aaye'],
  ['wo kaun sa gana tha jo tum hi ho karke tha', 'tum hi ho'],
  ['woh konsa song tha hello darkness my old friend', 'hello darkness my old friend'],
  ['bhai woh konsa gaana tha yaar channa mereya mereya', 'channa mereya mereya'],
  ['konsa gaana hai woh tum hi ho wala', 'tum hi ho'],
  ['woh gaana konsa tha tum paas aaye', 'tum paas aaye'],
  ['woh konsi song thi is this the real life', 'is this the real life'],
  ['woh konsa gaana tha dheere dheere se meri zindagi mein aana', 'dheere dheere se meri zindagi mein aana']
]) {
  const got = (L.extractLyric(t) || {}).lyric;
  const intent = extractIntent(t).intent;
  report(got === want && intent === 'IDENTIFY_BY_LYRICS', `"${t}" -> ${intent}, words "${got}"`);
}
for (const t of ['ye konsa gaana hai', 'yeh kaunsa gaana chal raha hai', 'woh konsa gaana tha', 'woh konsa gaana tha jo abhi baj raha tha',
  'woh konsa gaana tha arijit ka', 'woh konsa gaana tha aashiqui 2 ka']) {
  report(L.extractLyric(t) === null && extractIntent(t).intent !== 'IDENTIFY_BY_LYRICS', `"${t}" is not a lyric request`);
}

// ---------------------------------------------------------------- 2. matching words in lyrics
const HELLO = "Hello, it's me\nI was wondering if after all these years you'd like to meet\n...\nHello from the other side\nI must've called a thousand times";
report(L.lyricsContain(HELLO, 'hello from the other side'), 'finds the exact line');
report(L.lyricsContain('Channa mereyaa mereyaa, beliya', 'channa mereya mereya'), 'tolerates doubled letters (mereyaa)');
report(!L.lyricsContain(HELLO, 'hello darkness my old friend'), 'does not match a different line that shares a word');
report(!L.lyricsContain('', 'tum hi ho'), 'no lyrics -> no match');

// ---------------------------------------------------------------- 3. checking a song's lyrics
(async () => {
  {
    const rowsFor = (params) => params.track_name === 'Hello' ? [{ trackName: 'Hello', artistName: 'Adele', plainLyrics: HELLO }] : [];
    const search = async (params) => rowsFor(params);
    report(await L.verifyLyric({ title: 'Hello', artist: 'Adele' }, 'hello from the other side', { search }) === true, 'verify: line in the song -> true');
    report(await L.verifyLyric({ title: 'Hello', artist: 'Adele' }, 'hello darkness my old friend', { search }) === false, 'verify: line not in the song -> false');
    report(await L.verifyLyric({ title: 'Unknown', artist: 'X' }, 'tum hi ho', { search }) === null, 'verify: song not in LRCLIB -> null (unknown)');
  }

  // ---------------------------------------------------------------- 4. resolver: when to play, when to ask
  let n = 0;
  const T = (name, artist, popularity, album) => ({ id: `l${++n}`, uri: `spotify:track:l${n}`, name, artists: [{ name: artist }], album: { name: album || name, images: [] }, popularity });
  const CATALOG = [
    T('Hello', 'Adele', 90, '25'), T('Hello Darkness', 'Lookalike Band', 50),
    T('Stand by Me', 'Ben E. King', 85), T('Tum Hi Ho', 'Arijit Singh', 88, 'Aashiqui 2'),
    T('Let It Be', 'The Beatles', 88), T('Dil Chahta Hai', 'Shankar Mahadevan', 80),
    // Real-account check 2026-12-21: covers named after the hook outrank the real song.
    T('I Came in Like a Wrecking Ball', 'Mflex Sounds', 40), T('Wrecking Ball', 'Miley Cyrus', 90),
    T('Is This Real Life', 'Samoss', 30),
    T('We Found Love', 'Rihanna', 90), T('We Found Love', 'In A Hopeless Place', 10)
  ];
  // What LRCLIB "knows": title|artist -> lyrics. Missing = not in LRCLIB.
  const LYR = {
    'hello|adele': HELLO,
    'hello darkness|lookalike band': 'hello darkness hello light',
    'stand by me|ben e king': 'when the night has come ... stand by me, oh stand by me',
    'tum hi ho|arijit singh': 'hum tere bin ab reh nahi sakte ... tum hi ho',
    'let it be|the beatles': 'speaking words of wisdom, let it be',
    'wrecking ball|miley cyrus': 'i came in like a wrecking ball, i never hit so hard in love',
    'we found love|rihanna': 'we found love in a hopeless place',
    'we found love|in a hopeless place': 'we found love in a hopeless place'
  };
  const words = (s) => normalize(s).split(' ').filter(Boolean);
  async function search(q) {
    const f = q.match(/^track:"([^"]*)" artist:"([^"]*)"$/);
    if (f) return CATALOG.filter((t) => normalize(t.name).includes(normalize(f[1])) && normalize(t.artists[0].name).includes(normalize(f[2])));
    const qw = words(q);
    return CATALOG.map((t) => ({ t, h: qw.filter((w) => words(t.name + ' ' + t.artists[0].name).includes(w)).length }))
      .filter((x) => x.h > 0).sort((a, b) => b.h - a.h || b.t.popularity - a.t.popularity).map((x) => x.t).slice(0, 10);
  }
  const lyricsDeps = { enabled: () => true, verify: (song, line) => L.verifyLyric(song, line, {
    search: async (p) => { const l = LYR[normalize(p.track_name) + '|' + normalize(p.artist_name || '')]; return l ? [{ plainLyrics: l }] : []; }
  }) };
  const noLlm = { enabled: () => false };
  const run = (query, lyrics = lyricsDeps) => resolveSong({ query, alternatives: [], implicit: false }, { search, llm: noLlm, lyrics });
  const who = (r) => r.track ? `${r.action} ${r.track.name} — ${r.track.artists.join(', ')}` : `${r.action} [${(r.options || []).map((o) => o.name + ' — ' + o.artists[0]).join(', ')}]`;

  {
    const r = await run('that old song with stand by me play it');
    report(r.action === 'play' && r.track.artists[0] === 'Ben E. King' && r.source === 'lyrics', `title-hook line, confirmed in the lyrics -> plays (${who(r)})`);
  }
  {
    const r = await run('find the song that goes something like tum hi ho, I think it\'s from Aashiqui 2');
    report(r.action === 'play' && r.track.name === 'Tum Hi Ho', `the vision example finds Tum Hi Ho (${who(r)})`);
  }
  {
    const r = await run('play the song that goes hello darkness my old friend');
    report(r.action !== 'play' && !(r.options || []).some((o) => o.name === 'Hello' || o.name === 'Hello Darkness'),
      `look-alike titles whose lyrics lack the line are neither played nor offered (${who(r)}: ${r.message})`);
    report(/couldn.t find a song with those words/.test(r.message), 'and Iris says it could not find a song with those words');
  }
  {
    const r = await run('us gaane ka naam kya hai jo dil chahta hai bolta hai');
    report(r.action === 'choose' && r.options[0].name === 'Dil Chahta Hai', `lyrics unknown to LRCLIB -> offered, not played (${who(r)})`);
  }
  {
    const r = await run('find the song that says i came in like a wrecking ball');
    report(r.action === 'play' && r.track.artists[0] === 'Miley Cyrus', `a hook-named cover with no lyrics doesn't play; the real song further down does (${who(r)})`);
  }
  {
    const r = await run('which song has the line is this real life');
    report(r.action !== 'play', `only an unchecked look-alike -> nothing plays (${who(r)})`);
  }
  {
    const r = await run('play the song with the line we found love in a hopeless place');
    report(r.action === 'choose' && r.options.some((o) => o.artists[0] === 'Rihanna'), `the song and a cover both have the words -> asks, with Rihanna offered (${who(r)})`);
  }
  {
    const r = await run('that old song with stand by me plate');
    report(r.action === 'play' && r.track.artists[0] === 'Ben E. King', `"play it" heard as "plate" is dropped from the line (${who(r)})`);
  }
  {
    const r = await run('play the song that goes hello darkness my old friend', { enabled: () => true, verify: async () => { throw new Error('timeout'); } });
    report(r.source !== 'lyrics' && r.debug.errors.some((e) => /timeout/.test(e)), `LRCLIB down -> the title search answers as before (${who(r)})`);
  }
  {
    const r = await run('that old song with stand by me play it', { enabled: () => false });
    report(r.source !== 'lyrics', `IRIS_LYRICS=off -> no lyric check (${who(r)})`);
  }

  console.log(fails ? `\n${fails} LYRICS TEST(S) FAILED` : '\nALL LYRICS TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
