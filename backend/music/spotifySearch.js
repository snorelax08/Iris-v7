
'use strict';

const axios = require('axios');

const SEARCH_URL = 'https://api.spotify.com/v1/search';
// Spotify capped search `limit` at 10 in Feb 2026 (larger values are rejected).
const LIMIT = Math.max(
  1,
  Math.min(10, parseInt(process.env.AKON_SEARCH_LIMIT || '10', 10) || 10)
);
const TYPES = ['track', 'artist', 'album', 'playlist'];

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 300;
const cache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cacheGet(key) {
  const hit = cache.get(key);

  if (!hit) return null;

  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }

  cache.delete(key);
  cache.set(key, hit);

  return hit.items;
}

function cacheSet(key, items) {
  cache.set(key, { at: Date.now(), items });

  while (cache.size > CACHE_MAX) {
    cache.delete(cache.keys().next().value);
  }
}

async function searchTracks(query, getToken, opts = {}) {
  return searchSpotify(query, 'track', getToken, opts);
}

// Phase 2: the same cached, retried search for artists, albums and playlists.
async function searchSpotify(
  query,
  type,
  getToken,
  { retries = 1, cacheScope = 'default' } = {}
) {
  if (!TYPES.includes(type)) throw new Error(`unsupported search type: ${type}`);
  // Authenticate before checking the cache.
  const token = await getToken();

  // Each Spotify account gets its own market-specific search cache.
  const cacheKey = `${cacheScope}:${type}:${query}`;
  const cached = cacheGet(cacheKey);

  if (cached) return cached;

  try {
    const res = await axios.get(SEARCH_URL, {
      params: {
        q: query,
        type,
        limit: LIMIT,
        market: 'from_token'
      },
      headers: {
        Authorization: `Bearer ${token}`
      },
      timeout: 4000
    });

    const bucket = res.data && res.data[type + 's'];
    // Playlist search can contain null entries; drop them here.
    const items = ((bucket && bucket.items) || []).filter(Boolean);

    cacheSet(cacheKey, items);

    return items;
  } catch (err) {
    const status = err.response && err.response.status;

    if (
      retries > 0 &&
      (status === 429 || (status >= 500 && status < 600))
    ) {
      const retryAfter = parseInt(
        (err.response.headers || {})['retry-after'] || '1',
        10
      );

      await sleep(Math.min(2000, Math.max(250, retryAfter * 1000)));

      return searchSpotify(query, type, getToken, {
        retries: retries - 1,
        cacheScope
      });
    }

    const error = new Error(
      `spotify_search_failed:${status || err.code || err.message}`
    );

    error.status = status;
    throw error;
  }
}

// Phase 2: the signed-in user's own playlists (needs the playlist-read-private scope
// for private ones). One page of 50 is enough to match a spoken name.
async function getMyPlaylists(getToken) {
  const token = await getToken();
  try {
    const res = await axios.get('https://api.spotify.com/v1/me/playlists', {
      params: { limit: 50 },
      headers: { Authorization: `Bearer ${token}` },
      timeout: 4000
    });
    return ((res.data && res.data.items) || []).filter(Boolean);
  } catch (err) {
    const status = err.response && err.response.status;
    const error = new Error(`spotify_playlists_failed:${status || err.code || err.message}`);
    error.status = status;
    throw error;
  }
}

// Phase 5: the songs in a (user-made) playlist found by discovery search. Readable for
// accessible user-owned playlists again since Dec 2026; Spotify's own editorial lists
// are not (discovery skips them). Feb 2026 renamed `track` to `item`; accept both.
async function getPlaylistItems(id, getToken, { cacheScope = 'default' } = {}) {
  const cacheKey = `${cacheScope}:playlist-items:${id}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const token = await getToken();
  try {
    const res = await axios.get(`https://api.spotify.com/v1/playlists/${encodeURIComponent(id)}/items`, {
      params: { limit: 50, market: 'from_token', additional_types: 'track' },
      headers: { Authorization: `Bearer ${token}` },
      timeout: 4000
    });
    const items = ((res.data && res.data.items) || [])
      .map((e) => e && (e.item || e.track))
      .filter((t) => t && t.type === 'track' && !t.is_local && t.uri);
    cacheSet(cacheKey, items);
    return items;
  } catch (err) {
    const status = err.response && err.response.status;
    const error = new Error(`spotify_playlist_items_failed:${status || err.code || err.message}`);
    error.status = status;
    throw error;
  }
}

function clearCache() {
  cache.clear();
}

module.exports = { searchTracks, searchSpotify, getMyPlaylists, getPlaylistItems, clearCache };
