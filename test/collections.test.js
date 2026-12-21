// Run with: npm test — backend/music/collections.js against a MOCK Spotify search.
// Proves the artist / album / playlist confidence gate offline; it does not prove what
// real Spotify search returns (see docs/MANUAL_CHECKS.md and the local check script).
'use strict';
const { resolveCollection } = require('../backend/music/collections');

const artist = (id, name) => ({ id, uri: `spotify:artist:${id}`, name, images: [] });
const album = (id, name, artists, release_date, album_type = 'album') => ({
  id, uri: `spotify:album:${id}`, name, artists: artists.map((n) => ({ name: n })), release_date, album_type, images: []
});
const playlist = (id, name, owner) => ({ id, uri: `spotify:playlist:${id}`, name, owner: { display_name: owner }, images: [] });

const CATALOG = {
  artist: {
    coldplay: [artist('coldplay', 'Coldplay'), artist('coldplaytribute', 'Coldplay Tribute Band')],
    shreya: [artist('shreya', 'Shreya Ghoshal'), artist('shreyaj', 'Shreya Jain')],
    'lucky ali': [artist('luckyali', 'Lucky Ali')],
    // Mirrors the real-account results of 2026-12-20 (duplicate profiles, no popularity field).
    'arijit singh': [artist('arijit1', 'Arijit Singh'), artist('arijit2', 'Arijit Singh'), artist('arijit3', 'Arijit Singh')],
    'the local train': [artist('tlt1', 'The Local Train'), artist('tlt2', 'The Local Train'), artist('tlmt', 'The Local Music Train')],
    qwxzz: [],
    kesariya: [artist('kes', 'Kesariya')]
  },
  track: {
    kesariya: [{ artists: [{ name: 'Pritam' }, { name: 'Arijit Singh' }] }, { artists: [{ name: 'Kesariya' }] }, { artists: [{ name: 'Someone' }] }],
    'arijit singh': [{ artists: [{ name: 'Arijit Singh' }] }, { artists: [{ name: 'Pritam' }, { name: 'Arijit Singh' }] }, { artists: [{ name: 'DJ X' }] }]
  },
  album: {
    'after hours': [album('afterhours', 'After Hours', ['The Weeknd'], '2020-03-20'), album('ahdeluxe', 'After Hours (Deluxe)', ['The Weeknd'], '2020-03-23')],
    'aashiqui 2': [album('aashiqui2', 'Aashiqui 2', ['Mithoon', 'Ankit Tiwari', 'Jeet Gannguli'], '2013-03-20')],
    'divide ed sheeran': [
      album('mcp', 'MCP Performs Ed Sheeran: Divide', ['MCP'], '2017-04-01'),
      album('lullaby', 'Lullaby Renditions of Ed Sheeran - Divide', ['Twinkle Twinkle Little Rock Star'], '2017-05-01'),
      album('divide', '÷ (Deluxe)', ['Ed Sheeran'], '2017-03-03')
    ],
    'aashiqui 2 mashup': [album('aashiqui2', 'Aashiqui 2', ['Mithoon'], '2013-03-20'), album('mashup', 'Aashiqui 2 Mashup', ['DJ Someone'], '2014-01-01')],
    'artist:the weeknd': [
      album('starboy', 'Starboy', ['The Weeknd'], '2016-11-25'),
      album('dawnfm', 'Dawn FM', ['The Weeknd'], '2022-01-07'),
      album('single', 'Some Single', ['The Weeknd'], '2024-05-01', 'single'),
      album('other', 'Tribute to The Weeknd', ['Cover Kings'], '2025-01-01')
    ]
  },
  playlist: {
    workout: [playlist('pubworkout', 'Workout Beats', 'Spotify user')],
    'punjabi 101': [playlist('p101', 'PUNJABI 101', 'someone'), playlist('p101b', 'Punjabi 101', 'another'), playlist('p101c', 'Punjabi 101', 'third')]
  }
};

const mine = [playlist('myworkout', 'Workout', 'me'), playlist('mychill', 'Chill evenings', 'me')];
const deps = {
  search: async (q, type) => (CATALOG[type][q.toLowerCase()] || []),
  myPlaylists: async () => mine
};

const cases = [
  [{ kind: 'artist', query: 'coldplay' }, { action: 'play', uri: 'spotify:artist:coldplay' }],
  [{ kind: 'artist', query: 'lucky ali' }, { action: 'play', uri: 'spotify:artist:luckyali' }],
  [{ kind: 'artist', query: 'shreya' }, { action: 'choose' }], // two Shreyas: ask
  [{ kind: 'artist', query: 'qwxzz' }, { action: 'not_found' }],
  // "play X song": a title even though an artist called Kesariya exists; a singer stays a singer.
  [{ kind: 'artist', query: 'kesariya', orTitle: true }, { action: 'title' }],
  [{ kind: 'artist', query: 'arijit singh', orTitle: true }, { action: 'play', uri: 'spotify:artist:arijit1' }],
  [{ kind: 'album', title: 'after hours' }, { action: 'play', uri: 'spotify:album:afterhours' }],
  [{ kind: 'album', title: 'aashiqui 2' }, { action: 'play', uri: 'spotify:album:aashiqui2' }],
  [{ kind: 'album', artist: 'the weeknd' }, { action: 'play', uri: 'spotify:album:dawnfm' }], // latest full album, not the single or a tribute
  [{ kind: 'artist', query: 'arijit singh' }, { action: 'play', uri: 'spotify:artist:arijit1' }], // identical names: Spotify's first
  [{ kind: 'artist', query: 'the local train' }, { action: 'play', uri: 'spotify:artist:tlt1' }],
  [{ kind: 'album', title: 'divide', artist: 'ed sheeran' }, { action: 'play', uri: 'spotify:album:divide' }], // ÷ is Divide; covers demoted
  [{ kind: 'album', title: 'after hours' }, { action: 'play', uri: 'spotify:album:afterhours' },
    [album('afterhours', 'After Hours', ['The Weeknd'], '2020-03-20'), album('ah2', 'After Hours', ['The Weeknd'], '2020-03-20'), album('ah3', 'After Hours', ['The Weeknd'], '2020-03-20')]],
  [{ kind: 'album', title: 'aashiqui 2' }, { action: 'play', uri: 'spotify:album:aashiqui2' },
    [album('aashiqui2', 'Aashiqui 2', ['Mithoon'], '2013-03-20'), album('aashiqui2b', 'Aashiqui 2', ['Mithoon'], '2013-03-20'), album('mashup', 'Aashiqui 2 Mashup', ['DJ Someone'], '2014-01-01')]],
  [{ kind: 'album', title: 'aashiqui 2 mashup' }, { action: 'play', uri: 'spotify:album:mashup' }], // asked for the mashup: not demoted
  [{ kind: 'playlist', title: 'workout', owner: 'me' }, { action: 'play', uri: 'spotify:playlist:myworkout' }],
  [{ kind: 'playlist', title: 'punjabi 101' }, { action: 'play', uri: 'spotify:playlist:p101' }]
];

(async () => {
  let fails = 0;
  for (const [req, want, items] of cases) {
    // An optional third element replaces the search results for that one case.
    const r = await resolveCollection(req, items ? { ...deps, search: async () => items } : deps);
    const uri = r.context && r.context.uri;
    const pass = r.action === want.action && (!want.uri || uri === want.uri);
    if (!pass) fails++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${req.kind} ${JSON.stringify(req)} -> ${r.action} ${uri || (r.options || []).map((o) => o.name).join(' | ')}`);
  }
  console.log(fails ? `\n${fails} COLLECTION TEST(S) FAILED` : '\nALL COLLECTION TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
