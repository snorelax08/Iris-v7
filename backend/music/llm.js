'use strict';
/**
 * OPTIONAL LLM fallback. Off unless a provider is configured:
 *
 *   IRIS_LLM_PROVIDER=gemini     + GEMINI_API_KEY      (free tier, Google AI Studio key)
 *   IRIS_LLM_PROVIDER=anthropic  + ANTHROPIC_API_KEY   (paid; also the old default when
 *                                                        only ANTHROPIC_API_KEY is set)
 *   IRIS_LLM_PROVIDER=none                              (default)
 *
 * The LLM never picks what plays and never controls playback directly. For a request
 * the rules could not resolve it returns ONE JSON answer:
 *   { kind: 'command'|'song'|'lyric'|'unknown', command: string|null,
 *     candidates: [{ title, artist }] }
 * - `command` is a short plain command ("next", "not this one", "play songs by X") that
 *   the app re-reads with the normal rules parser, so only intents the rules already
 *   know can come out of it;
 * - `candidates` are searched on Spotify and must pass the stricter ranking gate (and,
 *   for a lyric line, the LRCLIB lyric check) before anything plays.
 *
 * Only the spoken request text is sent. Keys are read from the environment and never
 * logged. On the Gemini free tier Google may use the text to improve its products
 * (accepted by the owner, 2026-12-21).
 */
const axios = require('axios');

const SYSTEM = [
  'You help a voice-controlled music player understand a spoken request that its rules could not.',
  'Input may be English, Hindi or Hinglish in Latin script, with speech-recognition errors and filler words.',
  'Respond with ONLY a JSON object, no prose, no code fences:',
  '{"kind":"command"|"song"|"lyric"|"unknown","command":string|null,"candidates":[{"title":string,"artist":string|null}]}',
  'kind "command": the user wants a player action or a kind of music. Put ONE short English command in "command",',
  'using only these forms: "pause", "resume", "next", "previous", "restart", "volume up", "volume down",',
  '"volume <0-100>", "mute", "unmute", "shuffle on", "shuffle off", "repeat this song", "repeat this playlist",',
  '"repeat off", "not this one", "play that again", "option one|two|three", "play songs by <artist>",',
  '"play more songs by this artist", "play the album <album>", "play more songs like this",',
  '"play <mood/genre/language/activity words> songs". Leave candidates empty.',
  'kind "song": the user named a song (maybe misheard). kind "lyric": the user quoted words from a song.',
  'For song/lyric put up to 3 real songs in candidates, most likely first, with the official title as on Spotify',
  '(romanised for Hindi songs) and the original artist, never a cover. command null.',
  'If unsure or you do not recognise a real song, use kind "unknown" with empty candidates. Never invent songs.'
].join(' ');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const KINDS = new Set(['command', 'song', 'lyric', 'unknown']);
const EMPTY = Object.freeze({ kind: 'unknown', command: null, candidates: [] });

function env(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function providerName() {
  const p = String(env('IRIS_LLM_PROVIDER', '')).toLowerCase();
  if (p) return p;
  return process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'none'; // keeps the pre-Phase-7 behaviour
}

function enabled() {
  const p = providerName();
  if (p === 'gemini') return !!process.env.GEMINI_API_KEY;
  if (p === 'anthropic') return !!process.env.ANTHROPIC_API_KEY;
  return false;
}

// Owner's decision 2026-12-21 (after the bake-off): the LLM is used for lyric lines only.
// Lyrics: 16/17 right, checked by LRCLIB. Commands: 1 real song became a command and the
// median answer took 5 s, so IRIS_LLM_FOR=all stays an explicit opt-in.
function useFor() {
  return String(env('IRIS_LLM_FOR', 'lyrics')).toLowerCase() === 'all' ? 'all' : 'lyrics';
}
// A lyric search may wait longer than a command: the free tier answered in ~5 s (90%: 8.6 s).
const lyricTimeoutMs = () => parseInt(env('IRIS_LLM_LYRIC_TIMEOUT_MS', '9000'), 10);

const timeoutMs = () => parseInt(env('IRIS_LLM_TIMEOUT_MS', env('AKON_LLM_TIMEOUT_MS', '2500')), 10);

// ---------------------------------------------------------------- providers (text in, text out)

async function geminiCall(text, post, opt) {
  // SEBAS check 2026-12-21: 2.5 models are "no longer available to new users" (404).
  // Google's current Flash-Lite is gemini-3.5-flash-lite; IRIS_LLM_MODEL overrides it.
  const model = opt.model || env('IRIS_LLM_MODEL', DEFAULT_GEMINI_MODEL);
  const generationConfig = { temperature: 0, maxOutputTokens: 256, responseMimeType: 'application/json' };
  // Thinking adds seconds; a voice command can't wait. Flash-Lite already defaults to
  // "minimal"; other 3.x models get "low"; older 2.5 models take a budget of 0.
  if (/^gemini-2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  else if (/^gemini-3/.test(model) && !/flash-lite/.test(model)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  const res = await post(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig
    },
    { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY, 'content-type': 'application/json' }, timeout: opt.timeout }
  );
  const c = res.data && res.data.candidates && res.data.candidates[0];
  return ((c && c.content && c.content.parts) || []).map((p) => p.text || '').join('');
}

async function anthropicCall(text, post, opt) {
  const res = await post(
    'https://api.anthropic.com/v1/messages',
    { model: opt.model || env('IRIS_LLM_MODEL', env('AKON_LLM_MODEL', 'claude-haiku-4-5')), max_tokens: 256, system: SYSTEM, messages: [{ role: 'user', content: text }] },
    { headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, timeout: opt.timeout }
  );
  return (res.data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

const PROVIDERS = { gemini: geminiCall, anthropic: anthropicCall };

// ---------------------------------------------------------------- validation

function parseJson(text) {
  const clean = String(text || '').replace(/```json|```/g, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(clean.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Whatever the model said -> a safe, bounded answer. Unknown shapes become EMPTY. */
function sanitize(raw) {
  if (!raw || typeof raw !== 'object' || !KINDS.has(raw.kind)) return EMPTY;
  const candidates = (Array.isArray(raw.candidates) ? raw.candidates : [])
    .map((c) => c && { title: str(c.title, 100), artist: str(c.artist, 80) })
    .filter((c) => c && c.title)
    .slice(0, 3);
  const command = raw.kind === 'command' ? str(raw.command, 80) : null;
  if (raw.kind === 'command' && !command) return EMPTY;
  return { kind: raw.kind, command, candidates: raw.kind === 'command' ? [] : candidates };
}

// ---------------------------------------------------------------- budget + cache

const cache = new Map(); // utterance -> answer (bounded)
const CACHE_MAX = 300;
let day = '';
let used = 0;

function underBudget() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = 0; }
  return used < parseInt(env('IRIS_LLM_DAILY_MAX', '200'), 10);
}

// Busy or slow provider (SEBAS bake-off 2026-12-21: Gemini 503 "high demand" and timeouts).
const RETRYABLE = (err) => !err.response || [429, 500, 502, 503, 504].includes(err.response.status);
const describe = (err) => {
  // Status and the provider's message only: never the request config (it holds the key).
  const body = err.response && err.response.data && (err.response.data.error || err.response.data);
  const msg = body && (body.message || (body.error && body.error.message));
  return err.response ? `${err.response.status} ${msg || ''}`.trim() : err.message;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * interpret(utterance, deps?) -> { kind, command, candidates, model?, failed? }.
 * Never throws: any error, timeout, rate limit or exhausted budget gives kind 'unknown'
 * with `failed` set (so a caller can tell "the call failed" from "the model didn't know"),
 * and the rules' answer stands. Failed calls are not cached.
 *
 * deps (all optional): post (tests), timeout (ms), retries (extra tries on 429/5xx/timeouts,
 * with backoff), fallbackModel (tried once if the main model stays busy).
 * The app uses no retries: a voice command can't wait. IRIS_LLM_FALLBACK_MODEL sets the
 * fallback for the app too (off by default, since it can double the wait).
 */
async function interpret(utterance, deps = {}) {
  if (!enabled()) return EMPTY;
  const text = String(utterance || '').trim().slice(0, 300);
  if (!text) return EMPTY;
  const key = text.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  if (!underBudget()) {
    console.warn('[Iris:llm] daily budget reached; rules only until tomorrow');
    return Object.assign({}, EMPTY, { failed: 'budget' });
  }
  const call = PROVIDERS[providerName()];
  const post = deps.post || axios.post;
  const timeout = deps.timeout || timeoutMs();
  const retries = deps.retries || 0;
  const fallback = deps.fallbackModel || env('IRIS_LLM_FALLBACK_MODEL', '');
  const models = [null];
  if (fallback) models.push(fallback);
  let last = null;
  for (const model of models) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (!underBudget()) return Object.assign({}, EMPTY, { failed: 'budget' });
      used++;
      try {
        const answer = sanitize(parseJson(await call(text, post, { model, timeout })));
        const out = model ? Object.assign({}, answer, { model }) : answer;
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(key, out);
        return out;
      } catch (err) {
        last = err;
        console.warn(`[Iris:llm] ${model ? `fallback ${model} ` : ''}skipped:`, describe(err));
        if (!RETRYABLE(err)) break;
        if (attempt < retries) await wait((deps.backoffMs || 2000) * Math.pow(2, attempt));
      }
    }
    if (last && !RETRYABLE(last)) break; // bad key or bad request: another model won't help
  }
  return Object.assign({}, EMPTY, { failed: last ? describe(last) : 'unknown' });
}

/** Song guesses only (the resolver's original interface). */
async function llmExtract(utterance, deps) {
  return (await interpret(utterance, deps)).candidates;
}

function _reset() { cache.clear(); used = 0; day = ''; }

module.exports = { interpret, llmExtract, enabled, providerName, useFor, lyricTimeoutMs, sanitize, _reset, DEFAULT_GEMINI_MODEL };
