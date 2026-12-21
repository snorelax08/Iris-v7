'use strict';
/**
 * Phase 2: resolve an artist, album or playlist request to a Spotify CONTEXT uri
 * (spotify:artist:…, spotify:album:…, spotify:playlist:…) that the browser plays with
 * `context_uri`. Same confidence-gate idea as the track resolver: play only on a clear
 * match, offer options when close, otherwise say not found. Never guesses a track.
 *
 * Dependencies are injected so this runs offline in tests:
 *   deps.search(query, type) -> Spotify search items for type 'artist' | 'album' | 'playlist'
 *   deps.myPlaylists()       -> the signed-in user's playlists (optional)
 *
 * Artist "top tracks" was removed from the Web API (Feb 2026), so an artist plays as
 * its artist context, which Spotify fills with that artist's popular songs.
 */
const { phoneticTokens, titleSimilarity, artistSimilarity } = require('./text');

const PLAY_AT = 0.8; // best score needed to play without asking
const ASK_AT = 0.5; // below this nothing is offered
const MARGIN = 0.08; // a runner-up this close to the best means "ask"

function art(item) {
  const imgs = (item && item.images) || [];
  return imgs.length ? imgs[0].url : null;
}

function asOption(kind, item, score) {
  let subtitle = '';
  if (kind === 'album') subtitle = (item.artists || []).map((a) => a.name).join(', ');
  if (kind === 'playlist') subtitle = item.owner && item.owner.display_name ? `Playlist by ${item.owner.display_name}` : 'Playlist';
  if (kind === 'artist') subtitle = 'Artist';
  return {
    kind,
    uri: item.uri,
    id: item.id,
    name: item.name,
    // `artists` keeps the shape the "Did you mean" cards already render.
    artists: [subtitle],
    art: art(item),
    releaseDate: item.release_date || null,
    score: Number(score.toFixed(3))
  };
}

// Search order is Spotify's relevance; a small prior keeps ties in that order.
const prior = (i) => 0.03 * Math.max(0, 1 - i / 10);

// Real-account check (2026-12-20): normalize() drops "÷", so Ed Sheeran's "÷ (Deluxe)"
// never matched "divide". Spell the album-title symbols out and drop edition tags so the
// official release compares on its plain title.
const SYMBOLS = [[/÷/g, ' divide '], [/×/g, ' multiply '], [/\+/g, ' plus '], [/=/g, ' equals '], [/−/g, ' subtract ']];
const EDITION = /[([][^)\]]*\b(deluxe|edition|expanded|remaster(ed)?|anniversary|version|explicit|clean|bonus)\b[^)\]]*[)\]]|\s-\s.*\b(deluxe|edition|remaster(ed)?|version)\b.*$/gi;
function cleanName(name) {
  let s = String(name || '');
  for (const [re, word] of SYMBOLS) s = s.replace(re, word);
  return s.replace(EDITION, ' ').replace(/\s+/g, ' ').trim();
}

// Covers, tributes and mashups crowd official releases out of search and there is no
// popularity field any more (Feb 2026), so they lose half their score unless asked for.
const JUNK = /\b(performs?|renditions?|lullaby|lullabies|tribute|karaoke|covers?|made famous|in the style of|mash ?up|instrumental versions?)\b/i;
function junkFactor(query, name) {
  const m = String(name || '').match(JUNK);
  if (!m) return 1;
  return new RegExp(`\\b${m[1].split(' ')[0]}`, 'i').test(String(query || '')) ? 1 : 0.5;
}

function scoreArtist(query, item, i) {
  const q = phoneticTokens(query);
  const name = phoneticTokens(item.name);
  // Two-way similarity, so "Coldplay" beats "Coldplay Tribute Band" while a first name
  // alone ("Shreya") stays ambiguous between artists who share it.
  return Math.min(1, titleSimilarity(q, name) * junkFactor(query, item.name) + prior(i));
}

function scoreAlbum(title, artist, item, i) {
  const t = titleSimilarity(phoneticTokens(cleanName(title)), phoneticTokens(cleanName(item.name))) * junkFactor(title, item.name);
  if (!artist) return Math.min(1, t + prior(i));
  const a = artistSimilarity(phoneticTokens(artist), (item.artists || []).map((x) => phoneticTokens(x.name)));
  // The named artist must count: "Divide" by MCP is not "Divide" by Ed Sheeran.
  return Math.min(1, t * (0.4 + 0.6 * a) + prior(i));
}

function scorePlaylist(title, item, i) {
  return Math.min(1, titleSimilarity(phoneticTokens(title), phoneticTokens(cleanName(item.name))) * junkFactor(title, item.name) + prior(i));
}

// Real-account check: three "Arijit Singh" profiles, three "Punjabi 101" playlists and two
// "After Hours" editions all scored 1, so the margin rule asked every time. A user can't
// pick between identical names by voice, so keep one per name: the best score, then
// Spotify's earliest (most relevant) result. Truly different names still ask.
function collapseSameName(scored) {
  const byName = new Map();
  scored.forEach((s, i) => {
    const key = phoneticTokens(cleanName(s.item.name)).join(' ');
    const kept = byName.get(key);
    if (!kept || s.score > kept.score || (s.score === kept.score && i < kept.i)) byName.set(key, { ...s, i });
  });
  return [...byName.values()];
}

function decide(kind, scored, label) {
  scored = collapseSameName(scored);
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const [best, second] = scored;
  if (!best || best.score < ASK_AT) {
    return { action: 'not_found', options: [], confidence: best ? best.score : 0, message: `I couldn't find that ${label}.` };
  }
  const options = scored.slice(0, 3).map((s) => asOption(kind, s.item, s.score));
  if (best.score >= PLAY_AT && (!second || best.score - second.score >= MARGIN || second.score < PLAY_AT)) {
    return { action: 'play', context: options[0], options, confidence: best.score, message: `Playing ${options[0].name}.` };
  }
  return {
    action: 'choose',
    options,
    confidence: best.score,
    message: 'Did you mean: ' + options.map((o, i) => `${i + 1}) ${o.name}`).join(', ') + '? Say "option one", "two" or "three".'
  };
}

// "play X song": X is the singer only if Spotify's songs for X are mostly by X ("arijit
// singh"); for a title ("kesariya") they are by other people. An artist named exactly like
// a title nearly always exists, so the artist search alone can't tell.
async function isTitle(query, deps) {
  const tracks = await deps.search(query, 'track');
  const q = phoneticTokens(query);
  const by = tracks.filter((t) => (t.artists || []).some((a) => {
    const name = phoneticTokens(a.name);
    return q.every((w) => name.includes(w));
  }));
  return tracks.length > 0 && by.length * 2 < tracks.length;
}

async function resolveArtist(req, deps) {
  if (req.orTitle && await isTitle(req.query, deps)) {
    return { action: 'title', options: [], confidence: 0, message: '' };
  }
  const items = await deps.search(req.query, 'artist');
  return decide('artist', items.map((item, i) => ({ item, score: scoreArtist(req.query, item, i) })), 'artist');
}

async function resolveAlbum(req, deps) {
  const title = req.title || '';
  const artist = req.artist || '';
  if (!title && artist) {
    // "latest album by X": newest release among albums credited to that artist.
    const items = await deps.search(`artist:${artist}`, 'album');
    const q = phoneticTokens(artist);
    const own = items
      .filter((a) => artistSimilarity(q, (a.artists || []).map((x) => phoneticTokens(x.name))) >= PLAY_AT)
      .sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')));
    const albums = own.filter((a) => a.album_type === 'album');
    const newest = (albums.length ? albums : own)[0];
    if (!newest) return { action: 'not_found', options: [], confidence: 0, message: `I couldn't find albums by ${artist}.` };
    const opt = asOption('album', newest, 1);
    return { action: 'play', context: opt, options: [opt], confidence: 1, message: `Playing ${opt.name}.` };
  }
  const query = artist ? `${title} ${artist}` : title;
  const items = await deps.search(query, 'album');
  return decide('album', items.map((item, i) => ({ item, score: scoreAlbum(title, artist, item, i) })), 'album');
}

async function resolvePlaylist(req, deps) {
  const title = req.title || req.query || '';
  if (req.owner === 'me' && deps.myPlaylists) {
    const mine = await deps.myPlaylists();
    const scored = mine.map((item, i) => ({ item, score: scorePlaylist(title, item, i) }));
    const r = decide('playlist', scored, 'playlist');
    if (r.action === 'play') return r;
    // Not one of the user's own: fall through to a public playlist search.
  }
  const items = await deps.search(title, 'playlist');
  return decide('playlist', items.map((item, i) => ({ item, score: scorePlaylist(title, item, i) })), 'playlist');
}

/**
 * resolveCollection({ kind, query, title?, artist?, owner? }, deps) -> {
 *   action: 'play' | 'choose' | 'not_found', context?, options, confidence, message
 * }
 */
async function resolveCollection(req, deps) {
  const started = Date.now();
  let result;
  if (req.kind === 'artist') result = await resolveArtist(req, deps);
  else if (req.kind === 'album') result = await resolveAlbum(req, deps);
  else if (req.kind === 'playlist') result = await resolvePlaylist(req, deps);
  else throw new Error(`unknown collection kind: ${req.kind}`);
  result.confidence = Number((result.confidence || 0).toFixed(3));
  result.kind = req.kind;
  result.debug = { ms: Date.now() - started };
  return result;
}

module.exports = { resolveCollection, PLAY_AT, ASK_AT };
