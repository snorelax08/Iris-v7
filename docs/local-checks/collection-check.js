// Phase 2 real-Spotify check for artist / album / playlist lookup. READ-ONLY: it calls
// Iris's own /api/collection and never starts or changes playback.
//
// How to run: start Iris locally (npm start), sign in to Spotify in the browser, open
// DevTools (F12) -> Console on the Iris tab, paste this whole file and press Enter.
// It prints one PASS/FAIL row per request against real Spotify search results.
(async () => {
  const cases = [
    [{ kind: 'artist', query: 'coldplay' }, 'Coldplay'],
    [{ kind: 'artist', query: 'arijit singh' }, 'Arijit Singh'],
    [{ kind: 'artist', query: 'lucky ali' }, 'Lucky Ali'],
    [{ kind: 'artist', query: 'the local train' }, 'The Local Train'],
    [{ kind: 'artist', query: 'anuv jain' }, 'Anuv Jain'],
    [{ kind: 'album', title: 'after hours' }, 'After Hours'],
    [{ kind: 'album', title: 'aashiqui 2' }, 'Aashiqui 2'],
    [{ kind: 'album', title: 'divide', artist: 'ed sheeran' }, null],
    [{ kind: 'album', artist: 'the weeknd' }, null], // latest album: check the name by eye
    [{ kind: 'playlist', title: 'punjabi 101' }, null]
    // Add one of your own playlists, e.g. [{ kind: 'playlist', title: 'workout', owner: 'me' }, 'Workout'],
  ];
  const rows = [];
  for (const [req, want] of cases) {
    try {
      const r = await fetch('/api/collection', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) }).then((x) => x.json());
      const got = r.context ? r.context.name : (r.options || []).map((o) => o.name).join(' | ');
      const pass = want ? r.action === 'play' && r.context && r.context.name.toLowerCase().startsWith(want.toLowerCase()) : r.action !== 'not_found';
      rows.push({ result: pass ? 'PASS' : 'CHECK', request: JSON.stringify(req), action: r.action || r.error, got, score: r.confidence });
    } catch (e) {
      rows.push({ result: 'ERROR', request: JSON.stringify(req), action: e.message, got: '', score: '' });
    }
  }
  console.table(rows);
})();
