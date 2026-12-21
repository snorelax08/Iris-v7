
'use strict';

const express = require('express');
const { getValidAccessToken } = require('../auth');
const { resolveSong } = require('../music/resolver');
const { searchTracks, searchSpotify, getMyPlaylists, getPlaylistItems } = require('../music/spotifySearch');
const { resolveCollection } = require('../music/collections');
const discovery = require('../music/discovery');
const llm = require('../music/llm');
const lyrics = require('../music/lyrics');
const { extractIntent } = require('../../shared/intent');

const router = express.Router();

router.post('/resolve', async (req, res) => {
  const body = req.body || {};
  const query = typeof body.query === 'string' ? body.query.slice(0, 200) : '';

  if (!query.trim()) {
    return res.status(400).json({ error: 'missing_query' });
  }

  const alternatives = Array.isArray(body.alternatives)
    ? body.alternatives
        .filter((a) => typeof a === 'string')
        .map((a) => a.slice(0, 200))
        .slice(0, 4)
    : [];

  const deps = {
    search: (q) =>
      searchTracks(
        q,
        () => getValidAccessToken(req),
        {
          cacheScope: req.session.spotifyUserId || req.sessionID
        }
      ),
    llm: {
      enabled: llm.enabled,
      extract: llm.llmExtract,
      interpret: (text, opts) => llm.interpret(text, opts),
      useFor: llm.useFor,
      lyricTimeoutMs: llm.lyricTimeoutMs
    },
    // Phase 6: picks for a lyric line are checked against LRCLIB (free, no key; IRIS_LYRICS=off disables).
    lyrics: {
      enabled: lyrics.enabled,
      verify: (song, line) => lyrics.verifyLyric(song, line)
    }
  };

  try {
    const result = await resolveSong(
      // noReinterpret: the app is already carrying out an LLM reading; don't loop.
      { query, alternatives, implicit: !!body.implicit, noReinterpret: !!body.noReinterpret },
      deps
    );

    const top = result.track || (result.options && result.options[0]);

    console.log(
      `[Iris:resolve] "${query}" -> ${result.action}` +
        (top ? ` ${top.name} — ${top.artists.join(', ')} (${top.score})` : '') +
        ` [${result.source}, ${result.debug.ms}ms, ${result.debug.queries.length} queries]`
    );

    res.json(result);
  } catch (err) {
    const status = err.status === 401 ? 401 : 502;
    console.error('[Iris:resolve] failed:', err.message);
    res.status(status).json({ error: err.message });
  }
});

// Phase 2: artist / album / playlist requests resolve to a context uri to play.
router.post('/collection', async (req, res) => {
  const body = req.body || {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 200).trim() : '');
  const kind = str(body.kind);
  if (!['artist', 'album', 'playlist'].includes(kind)) {
    return res.status(400).json({ error: 'bad_kind' });
  }
  const request = {
    kind,
    query: str(body.query),
    title: str(body.title),
    artist: str(body.artist),
    owner: body.owner === 'me' ? 'me' : '',
    orTitle: body.orTitle === true
  };
  if (!request.query && !request.title && !request.artist) {
    return res.status(400).json({ error: 'missing_query' });
  }

  const getToken = () => getValidAccessToken(req);
  const cacheScope = req.session.spotifyUserId || req.sessionID;
  const deps = {
    search: (q, type) => searchSpotify(q, type, getToken, { cacheScope }),
    myPlaylists: () => getMyPlaylists(getToken)
  };

  try {
    const result = await resolveCollection(request, deps);
    const top = result.context || (result.options && result.options[0]);
    console.log(
      `[Iris:collection] ${kind} "${request.title || request.query || request.artist}" -> ${result.action}` +
        (top ? ` ${top.name} (${top.score})` : '') + ` [${result.debug.ms}ms]`
    );
    res.json(result);
  } catch (err) {
    const status = err.status === 401 ? 401 : 502;
    console.error('[Iris:collection] failed:', err.message);
    res.status(status).json({ error: err.message });
  }
});

// Phase 5: mood / genre / language / activity discovery -> a queue of track uris.
const PREF_KEYS = ['mood', 'genre', 'language', 'activity', 'era', 'energy'];
router.post('/discover', async (req, res) => {
  const body = req.body || {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 120).trim() : '');
  const preferences = {};
  for (const k of PREF_KEYS) if (str((body.preferences || {})[k])) preferences[k] = str(body.preferences[k]).toLowerCase();
  const exclude = (Array.isArray(body.exclude) ? body.exclude : []).map(str).filter(Boolean).slice(0, 10);
  const similarTo = str(body.similarTo);
  if (!Object.keys(preferences).length && !similarTo) return res.status(400).json({ error: 'missing_preferences' });

  const getToken = () => getValidAccessToken(req);
  const cacheScope = req.session.spotifyUserId || req.sessionID;
  const deps = {
    search: (q, type) => searchSpotify(q, type, getToken, { cacheScope }),
    playlistItems: (id) => getPlaylistItems(id, getToken, { cacheScope })
  };
  try {
    const result = await discovery.discover({ preferences, exclude, similarTo, excludeSimilar: !!body.excludeSimilar }, deps);
    console.log(
      `[Iris:discover] "${result.label}" -> ${result.action} ${result.tracks.length} tracks ` +
        `(playlists: ${result.debug.playlists.length}, seeds: ${result.debug.seeds.length}, errors: ${result.debug.errors}) [${result.debug.ms}ms]`
    );
    res.json(result);
  } catch (err) {
    const status = err.status === 401 ? 401 : 502;
    console.error('[Iris:discover] failed:', err.message);
    res.status(status).json({ error: err.message });
  }
});

router.get('/intent', (req, res) => {
  res.json(extractIntent(String(req.query.text || '')));
});

module.exports = router;
