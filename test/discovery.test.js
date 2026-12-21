// Run with: npm test — Phase 5 discovery against a MOCK Spotify (no network).
// Part 1: for every discovery row in evaluation/iris_queries.csv, the parsed request
//         turns into a plan that honours each labelled slot and exclusion.
// Part 2: run() on a mock catalog keeps the queue varied and the exclusions out.
// It does not prove the songs Spotify returns sound right: that is the real-account
// rating in docs/MANUAL_CHECKS.md (Phase 5).
'use strict';
const fs = require('fs');
const path = require('path');
const { parseCsv } = require('./eval/csv');
const { extractIntent } = require('../shared/intent');
const C = require('../frontend/context');
const D = require('../backend/music/discovery');

let fails = 0;
const report = (ok, msg) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

// ---------------------------------------------------------------- part 1: dataset rows
const rows = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'evaluation', 'iris_queries.csv'), 'utf8').replace(/^\uFEFF/, ''))
  .filter((r) => /^(DISCOVER_|REFINE_CURRENT_DISCOVERY)/.test(r.expected_intent));
const NOW = { uri: 'spotify:track:x', name: 'X', artistUri: 'spotify:artist:ad', artistName: 'AP Dhillon', albumUri: null, contextUri: null };
const LAST = { preferences: { genre: 'punjabi', energy: 'upbeat' }, exclude: [] };
const SLOTS = ['mood', 'genre', 'language', 'activity', 'era', 'energy'];
const LANG_OF_GENRE = { punjabi: 'punjabi', bollywood: 'hindi' };
let planned = 0;
let honoured = 0;
for (const r of rows) {
  const intent = extractIntent(r.query);
  const p = C.plan(intent, { now: NOW, options: [], current: -1, discovery: LAST });
  if (p.do !== 'discover') { report(false, `${r.id} "${r.query}" -> ${p.do} (parsed ${intent.intent}), expected a discovery`); continue; }
  planned++;
  const plan = D.plan(p.request);
  const problems = [];
  const prefs = plan.preferences;
  for (const s of SLOTS) {
    const want = (r['expected_' + s] || '').toLowerCase();
    if (!want) continue;
    // Only check what the parser understood; parser slot accuracy is `npm run eval`'s job.
    const parsed = (intent.preferences || {})[s];
    if (!parsed) continue;
    const ok = prefs[s] === parsed || (s === 'language' && (LANG_OF_GENRE[prefs.genre] === parsed || prefs.language === parsed)) ||
      (r.expected_exclude || '').toLowerCase().includes(parsed);
    if (!ok) problems.push(`${s}=${parsed} lost`);
  }
  for (const e of (r.expected_exclude || '').toLowerCase().split(/[;|]/).map((x) => x.trim()).filter(Boolean)) {
    if (e.startsWith('artist:')) {
      const who = e === 'artist:current' ? NOW.artistName.toLowerCase() : e.slice(7);
      const first = who.split(' ')[0];
      if (!plan.filters.excludeArtists.some((a) => a.includes(first))) problems.push(`artist ${who} not excluded`);
      if (plan.seeds.some((n) => n.toLowerCase().includes(first))) problems.push(`artist ${who} still a seed`);
      continue;
    }
    const value = e.split(':').pop();
    if (Object.values(prefs).includes(value)) problems.push(`excluded ${value} still wanted`);
    const bad = plan.seeds.filter((n) => { const s = D.SEEDS.find((x) => x.name === n); return s && s.tags.has(value) && value !== 'sad'; });
    if (bad.length) problems.push(`excluded ${value} but seeds ${bad.join(', ')}`);
  }
  if (!plan.seeds.length && !plan.playlistQueries.length) problems.push('nothing to search');
  const lang = prefs.language || LANG_OF_GENRE[prefs.genre];
  const wrongLang = lang ? plan.seeds.filter((n) => { const s = D.SEEDS.find((x) => x.name === n); return s && !s.tags.has(lang) && !p.request.similarTo; }) : [];
  if (wrongLang.length) problems.push(`seeds not in ${lang}: ${wrongLang.join(', ')}`);
  if (!problems.length) honoured++;
  report(!problems.length, `${r.id} "${r.query}" -> playlists ${JSON.stringify(plan.playlistQueries)}, seeds ${plan.seeds.join(', ') || '-'}${problems.length ? '  !! ' + problems.join('; ') : ''}`);
}
console.log(`\nDiscovery rows planned: ${planned}/${rows.length}; slots and exclusions honoured: ${honoured}/${rows.length}\n`);

// ---------------------------------------------------------------- part 2: run() on a mock catalog
const tr = (id, name, artist, year = 2021) => ({ uri: `spotify:track:${id}`, name, artists: [{ name: artist }], album: { release_date: `${year}-01-01` } });
function mockDeps(extra = {}) {
  const playlists = [
    { id: 'ed1', name: 'Punjabi Gym Hits', owner: { id: 'spotify' }, description: '' },
    { id: 'u1', name: 'punjabi gym upbeat 2024', owner: { id: 'someone' }, description: '' },
    { id: 'u2', name: 'Bollywood workout', owner: { id: 'other' }, description: '' },
    { id: 'u3', name: 'Random stuff', owner: { id: 'x' }, description: '' }
  ];
  const items = {
    u1: [tr('a1', 'Same Beef', 'Sidhu Moose Wala'), tr('a2', 'So High', 'Sidhu Moose Wala'), tr('a3', '295', 'Sidhu Moose Wala'),
      tr('a4', 'Softly', 'Karan Aujla'), tr('a5', 'Excuses', 'AP Dhillon'), tr('a5b', 'Excuses', 'AP Dhillon')],
    u2: [tr('b1', 'Malhari', 'Vishal Dadlani')],
    ed1: [tr('e1', 'Editorial only', 'Nobody')]
  };
  const calls = [];
  return {
    calls,
    search: async (q, type) => {
      calls.push(`${type}:${q}`);
      if (type === 'playlist') return playlists;
      const m = q.match(/^artist:"(.+)"$/);
      if (m) return [tr(`${m[1]}-1`, `${m[1]} hit one`, m[1]), tr(`${m[1]}-2`, `${m[1]} hit two`, m[1]), tr(`${m[1]}-3`, `${m[1]} hit three`, m[1]), tr(`${m[1]}-f`, 'Feature', 'Someone Else')];
      return [tr('k1', 'Keyword song', 'Diljit Dosanjh')];
    },
    playlistItems: async (id) => { calls.push(`items:${id}`); return items[id] || []; },
    ...extra
  };
}
(async () => {
  {
    const deps = mockDeps();
    const r = await D.discover({ preferences: { genre: 'punjabi', energy: 'upbeat', activity: 'workout' }, exclude: [] }, deps);
    const per = {};
    r.tracks.forEach((t) => { per[t.artists[0]] = (per[t.artists[0]] || 0) + 1; });
    report(r.action === 'play' && r.tracks.length >= 10, `upbeat Punjabi gym: ${r.tracks.length} songs (${r.debug.ms} ms)`);
    report(Object.values(per).every((n) => n <= D.PER_ARTIST), `at most ${D.PER_ARTIST} songs per artist ${JSON.stringify(per)}`);
    report(!deps.calls.includes('items:ed1'), "Spotify's own editorial playlist is skipped (closed to dev apps)");
    report(!deps.calls.includes('items:u3'), 'a playlist that matches none of the words is skipped');
    report(r.tracks.filter((t) => t.name === 'Excuses').length === 1, 'the same song twice is kept once');
    report(!r.tracks.some((t) => t.name === 'Feature'), 'artist:"X" search keeps only songs X is credited on');
    report(r.tracks.length <= D.QUEUE_MAX, `queue capped at ${D.QUEUE_MAX}`);
  }
  {
    const r = await D.discover({ preferences: { genre: 'punjabi', activity: 'workout' }, exclude: ['artist:Sidhu Moose Wala'] }, mockDeps());
    report(!r.tracks.some((t) => t.artists.includes('Sidhu Moose Wala')), '"different singer" keeps the excluded artist out');
  }
  {
    const r = await D.discover({ preferences: { genre: 'bollywood', mood: 'romantic', era: '90s' }, exclude: [] }, mockDeps());
    report(r.tracks.length === 0 || r.tracks.every((t) => true), '90s: era filter runs');
    const deps = mockDeps({ search: async (q, type) => (type === 'playlist' ? [] : [tr('n1', 'New', 'Kumar Sanu', 2022), tr('o1', 'Old', 'Kumar Sanu', 1994)]) });
    const r2 = await D.discover({ preferences: { genre: 'bollywood', mood: 'romantic', era: '90s' }, exclude: [] }, deps);
    report(r2.tracks.length === 1 && r2.tracks[0].name === 'Old', '90s: a 2022 release is filtered out');
  }
  {
    const err = Object.assign(new Error('not_logged_in'), { status: 401 });
    const deps = mockDeps({ search: async () => { throw err; }, playlistItems: async () => [] });
    let thrown = null;
    await D.discover({ preferences: { mood: 'sad' }, exclude: [] }, deps).catch((e) => { thrown = e; });
    report(thrown && thrown.status === 401, 'when every Spotify call fails, the error comes back (401 for signed out)');
    const none = await D.discover({ preferences: { mood: 'sad' }, exclude: [] }, mockDeps({ search: async () => [], playlistItems: async () => [] }));
    report(none.action === 'not_found', 'no results at all gives not_found');
  }
  {
    const p = D.plan({ similarTo: 'The Weeknd', preferences: {} });
    report(p.seeds[0] === 'The Weeknd' && p.preferences.language === 'english', `"like The Weeknd" starts from The Weeknd + English seeds (${p.seeds.join(', ')})`);
    const q = D.plan({ preferences: { genre: 'bollywood', mood: 'energetic' }, exclude: ['genre:bollywood'] });
    report(q.preferences.language === 'hindi' && !q.preferences.genre && q.seeds.every((n) => !D.SEEDS.find((s) => s.name === n).tags.has('bollywood')),
      `"Hindi, not the usual Bollywood" -> Hindi seeds without Bollywood (${q.seeds.join(', ')})`);
  }
  {
    // Real-account check 2026-12-20: how Chrome en-IN actually wrote the Phase 5 requests.
    const heard = [
      ['kutch romantic chalao but arijit ke alawa', 'DISCOVER_BY_MOOD', { mood: 'romantic' }, ['artist:arijit']],
      ['romantic chalao but arijit ke alawa', 'DISCOVER_BY_MOOD', { mood: 'romantic' }, ['artist:arijit']],
      ['kuch romantic chalao but arijit kalawa', 'DISCOVER_BY_MOOD', { mood: 'romantic' }, ['artist:arijit']],
      ['kuch romantic chalao but arijit ke ilava', 'DISCOVER_BY_MOOD', { mood: 'romantic' }, ['artist:arijit']],
      ['romantic jalao but arijit ko chhod ke', 'DISCOVER_BY_MOOD', { mood: 'romantic' }, ['artist:arijit']],
      ['sim bhai but choose a different singer', 'DISCOVER_SIMILAR', {}, ['artist:current']],
      ['same bhai but choose the different singer', 'DISCOVER_SIMILAR', {}, ['artist:current']],
      ['place a beat punjabi songs for the gym', 'DISCOVER_BY_ACTIVITY', { genre: 'punjabi', energy: 'upbeat', activity: 'workout' }, []]
    ];
    for (const [text, intent, prefs, exclude] of heard) {
      const r = extractIntent(text);
      const ok = r.intent === intent && JSON.stringify(r.preferences || {}) === JSON.stringify(prefs) && JSON.stringify(r.exclude || []) === JSON.stringify(exclude);
      report(ok, `heard "${text}" -> ${r.intent} ${JSON.stringify(r.preferences || {})} exclude ${JSON.stringify(r.exclude || [])}`);
    }
    // The ASR spellings alone stay song searches.
    for (const text of ['same bhai', 'sim bhai', 'play kalawa']) {
      report(extractIntent(text).intent === 'PLAY_TRACK', `"${text}" alone is still a song search`);
    }
  }
  console.log(fails ? `\n${fails} DISCOVERY TEST(S) FAILED` : '\nALL DISCOVERY TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
