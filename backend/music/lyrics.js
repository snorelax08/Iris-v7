'use strict';
/**
 * Phase 6: find a song from a line of its lyrics.
 *
 *   extractLyric(text)  -> { lyric, from, artist } | null   (offline, no network)
 *   verifyLyric({ title, artist }, line) -> true | false | null
 *
 * Candidates come from the Spotify title search (and, later, the optional LLM). Each
 * one is checked against its real lyrics from LRCLIB (free, no key), so a title that
 * only looks like the line ("Hello" for "hello darkness my old friend") is not played.
 */
const axios = require('axios');
const { normalize } = require('./text');
const { lyricQuestion } = require('../../shared/intent');

const LRCLIB_URL = 'https://lrclib.net/api/search';
const TIMEOUT_MS = parseInt(process.env.IRIS_LYRICS_TIMEOUT_MS || '3500', 10);

function enabled() {
  return String(process.env.IRIS_LYRICS || 'lrclib').toLowerCase() !== 'off';
}

// ---------------------------------------------------------------- the lyric span

// Where the quoted words start: after "that goes", "jisme", "whose chorus says" ...
const CUE = new RegExp('\\b(?:' + [
  '(?:that|which|jo) (?:goes|says|sings|has the (?:line|lyrics?|words?)|has)',
  '(?:song|one|track|gaana|gana) (?:that |which )?(?:has|with) the (?:line|lyrics?|words?)',
  '(?:with|where) the (?:line|lyrics?|words?)',
  'where (?:the )?(?:singer|she|he|they) (?:says|sings|goes)',
  'whose (?:chorus|hook|line|lyrics?|words?) (?:says|goes|is)',
  '(?:jisme|jismein|jis mein|jisme ki)',
  'naam yaad nahi(?: hai)?(?: but| par| lekin)?',
  '(?:song|one|track) with',
  'gaane ka naam kya hai jo',
  'something like'
].join('|') + ')\\s+(.+)$');

// Words after the lyric that belong to the request, not the song.
const TAIL = [
  /\s+(?:se )?(?:shuru|start) hota hai$/,
  /\s+(?:aata|aati|aate|bolta|bolti|kehta|kehti|gaata|gaati)(?: hai)?$/,
  /\s+(?:play it|play that|play karo|play kar do|chalao|chala do|laga do|lagao|bajao|please)$/,
  // Real-account check 2026-12-21: Chrome wrote "...stand by me, play it" as "stand by me plate".
  /\s+plate$/
];
const LEAD = /^(?:something like|kuch|like|the line|line|lyrics?)\s+/;
// Clues after the lyric: "I think it's from Aashiqui 2", "sung by Arijit".
const FROM = /\s+(?:i think |maybe |probably |shayad )?(?:its|it is|thats|that is|which is) from (?:the )?(?:movie |film |album )?(.+)$/;
const FROM_HI = /\s+(?:(.+?) (?:film|movie) (?:ka|ki|se))$/;
const BY = /\s+(?:sung by|by the singer|singer is|gaaya hai) (.+)$/;

function trimTail(s) {
  let t = s;
  let prev;
  do {
    prev = t;
    for (const p of TAIL) t = t.replace(p, '').trim();
    t = t.replace(LEAD, '').trim();
  } while (t !== prev);
  return t;
}

/** Pulls the remembered words (and any film/artist clue) out of a lyric request. */
function extractLyric(text) {
  let t = normalize(text);
  const m = t.match(CUE);
  let span = m ? m[1] : lyricQuestion(t); // "woh konsa gaana tha ..." has no English-style cue
  if (!span) return null;
  let from = null;
  let artist = null;
  let c;
  if ((c = span.match(FROM)) || (c = span.match(FROM_HI))) { from = c[1].trim(); span = span.slice(0, c.index); }
  if ((c = span.match(BY))) { artist = c[1].trim(); span = span.slice(0, c.index); }
  span = trimTail(span.trim());
  if (span.split(' ').length < 2) return null;
  return { lyric: span, from: from, artist: artist };
}

// ---------------------------------------------------------------- matching lyrics

const squash = (s) => normalize(s).replace(/(.)\1+/g, '$1'); // "mereya" ~ "mereyaa", "dil" ~ "dill"

/** True when every word of the span appears, in order and close together, in the lyrics. */
function lyricsContain(lyrics, span) {
  const words = squash(lyrics).split(' ');
  const want = squash(span).split(' ').filter(Boolean);
  if (!want.length || !words.length) return false;
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== want[0]) continue;
    let j = 1;
    let k = i + 1;
    let gaps = 0;
    while (j < want.length && k < words.length && k - i <= want.length + 3) {
      if (words[k] === want[j]) j++;
      else gaps++;
      k++;
    }
    if (j === want.length && gaps <= 2) return true;
  }
  return false;
}

// ---------------------------------------------------------------- LRCLIB

/**
 * Spike 2026-12-21: LRCLIB's free-text search (`q`) matches titles, artists and albums,
 * NOT lyric text, and is full of covers named after the hook. So it is not a source of
 * candidates. What it does well is give the lyrics of a known song, so it is used to
 * CHECK a candidate: true = the words are in that song, false = they are not,
 * null = unknown (song not in LRCLIB, or LRCLIB unreachable).
 * deps.search(params) is injectable for tests; defaults to LRCLIB.
 */
async function lrclibSearch(params) {
  const res = await axios.get(LRCLIB_URL, {
    params,
    timeout: TIMEOUT_MS,
    // LRCLIB asks clients to name themselves; no user data is sent.
    headers: { 'User-Agent': 'Iris-v7 music assistant' }
  });
  return Array.isArray(res.data) ? res.data : [];
}

async function verifyLyric(song, line, deps = {}) {
  const search = deps.search || lrclibSearch;
  const params = { track_name: song.title };
  if (song.artist) params.artist_name = song.artist;
  const rows = (await search(params)).filter((r) => r && r.plainLyrics);
  if (!rows.length) return null;
  return rows.some((r) => lyricsContain(r.plainLyrics, line));
}

module.exports = { extractLyric, lyricsContain, verifyLyric, enabled };
