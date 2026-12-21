'use strict';
/**
 * LLM step, offline. The provider HTTP call is mocked, so these check our rules
 * (request shape, validation, budget, never-throw, what may play), not model quality.
 * Model quality is measured by `npm run eval:llm` on a machine with a real key.
 */
const llm = require('../backend/music/llm');
const { resolveSong } = require('../backend/music/resolver');
const { normalize } = require('../backend/music/text');

let fails = 0;
const report = (ok, msg) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

const FAKE_KEY = 'test-key-not-real-0000';
const setEnv = (vars) => {
  for (const k of ['IRIS_LLM_PROVIDER', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'IRIS_LLM_MODEL', 'IRIS_LLM_DAILY_MAX', 'IRIS_LLM_FOR']) delete process.env[k];
  Object.assign(process.env, vars);
  llm._reset();
};
const geminiReply = (obj) => ({ data: { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] } });

(async () => {
  // ---------------------------------------------------------------- switching on
  setEnv({});
  report(!llm.enabled() && llm.providerName() === 'none', 'no provider and no key -> off (default)');
  setEnv({ IRIS_LLM_PROVIDER: 'gemini' });
  report(!llm.enabled(), 'gemini without GEMINI_API_KEY -> off');
  setEnv({ ANTHROPIC_API_KEY: 'x' });
  report(llm.enabled() && llm.providerName() === 'anthropic', 'only ANTHROPIC_API_KEY set -> anthropic, as before this step');
  setEnv({ IRIS_LLM_PROVIDER: 'none', ANTHROPIC_API_KEY: 'x' });
  report(!llm.enabled(), 'IRIS_LLM_PROVIDER=none wins over a key');

  // ---------------------------------------------------------------- the Gemini request
  setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY });
  let seen = null;
  const post = async (url, body, cfg) => { seen = { url, body, cfg }; return geminiReply({ kind: 'command', command: 'next', candidates: [] }); };
  const a = await llm.interpret('skip this one and keep the playlist going', { post });
  report(a.kind === 'command' && a.command === 'next', `answer parsed (${JSON.stringify(a)})`);
  report(/\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/.test(seen.url), `default model gemini-3.5-flash-lite (${seen.url})`);
  report(seen.cfg.headers['x-goog-api-key'] === FAKE_KEY && !seen.url.includes(FAKE_KEY), 'key goes in the header, never the URL');
  report(seen.body.contents[0].parts[0].text === 'skip this one and keep the playlist going' && JSON.stringify(seen.body).length < 4000,
    'only the spoken text is sent (plus the fixed instructions)');
  report(!seen.body.generationConfig.thinkingConfig, 'Flash-Lite keeps its own "minimal" thinking (no thinking setting sent)');
  seen = null;
  await llm.interpret('Skip this one and keep the playlist going', { post });
  report(seen === null, 'same request again -> cached, no second call');

  setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY, IRIS_LLM_MODEL: 'gemini-3.6-flash' });
  await llm.interpret('x y', { post });
  report(/gemini-3\.6-flash:/.test(seen.url) && seen.body.generationConfig.thinkingConfig.thinkingLevel === 'low', 'IRIS_LLM_MODEL overrides; non-Lite 3.x models get thinkingLevel low');
  setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY, IRIS_LLM_MODEL: 'gemini-2.5-flash' });
  await llm.interpret('x y z', { post });
  report(seen.body.generationConfig.thinkingConfig.thinkingBudget === 0, '2.5 models (if your key still has them) get thinking budget 0');

  // ---------------------------------------------------------------- never throws, never leaks
  setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY });
  const warn = console.warn;
  let logged = '';
  console.warn = (...args) => { logged += args.join(' '); };
  const err = Object.assign(new Error('Request failed'), { config: { headers: { 'x-goog-api-key': FAKE_KEY } }, response: { status: 429, data: { error: { message: 'Resource exhausted' } } } });
  const b = await llm.interpret('anything', { post: async () => { throw err; } });
  console.warn = warn;
  report(b.kind === 'unknown', 'rate limit (429) -> unknown, rules answer stands');
  report(logged.includes('429') && !logged.includes(FAKE_KEY), `error logged without the key ("${logged}")`);

  setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY, IRIS_LLM_DAILY_MAX: '1' });
  let calls = 0;
  const counting = async () => { calls++; return geminiReply({ kind: 'unknown', command: null, candidates: [] }); };
  console.warn = () => {};
  await llm.interpret('one', { post: counting });
  await llm.interpret('two', { post: counting });
  console.warn = warn;
  report(calls === 1, 'daily budget: the 2nd distinct call is not made');

  // ---------------------------------------------------------------- busy provider: retries, fallback
  {
    setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY });
    const busy = Object.assign(new Error('busy'), { response: { status: 503, data: { error: { message: 'high demand' } } } });
    const urls = [];
    let k = 0;
    const flaky = async (url) => { urls.push(url); if (++k < 3) throw busy; return geminiReply({ kind: 'command', command: 'next', candidates: [] }); };
    console.warn = () => {};
    const r1 = await llm.interpret('retry me', { post: flaky, retries: 3, backoffMs: 1 });
    console.warn = warn;
    report(r1.command === 'next' && urls.length === 3 && !r1.failed, `503 twice, then OK with retries (${urls.length} calls)`);

    llm._reset();
    urls.length = 0;
    const alwaysBusyMain = async (url) => { urls.push(url); if (url.includes('gemini-3.5-flash-lite')) throw busy; return geminiReply({ kind: 'unknown', command: null, candidates: [] }); };
    console.warn = () => {};
    const r2 = await llm.interpret('fallback me', { post: alwaysBusyMain, retries: 1, backoffMs: 1, fallbackModel: 'gemini-3.1-flash-lite' });
    console.warn = warn;
    report(!r2.failed && r2.model === 'gemini-3.1-flash-lite' && urls.length === 3, `main model stays busy -> fallback model answers, and says so (${urls.length} calls)`);

    llm._reset();
    console.warn = () => {};
    const r3 = await llm.interpret('no retries in the app', { post: async () => { throw busy; } });
    console.warn = warn;
    report(r3.kind === 'unknown' && /503/.test(r3.failed), `app default: one try, failure is marked (failed: "${r3.failed}")`);

    llm._reset();
    let n401 = 0;
    const badKey = Object.assign(new Error('bad'), { response: { status: 400, data: { error: { message: 'API key not valid' } } } });
    console.warn = () => {};
    await llm.interpret('bad key', { post: async () => { n401++; throw badKey; }, retries: 3, backoffMs: 1, fallbackModel: 'x' });
    console.warn = warn;
    report(n401 === 1, 'a bad key is not retried or sent to the fallback');
  }

  // ---------------------------------------------------------------- validation
  report(llm.sanitize({ kind: 'delete everything', command: 'x' }).kind === 'unknown', 'unknown kind -> unknown');
  report(llm.sanitize({ kind: 'command', command: '' }).kind === 'unknown', 'command without text -> unknown');
  const many = llm.sanitize({ kind: 'song', candidates: [1, 2, 3, 4].map((i) => ({ title: 'T' + i, artist: 'A'.repeat(500) })) });
  report(many.candidates.length === 3 && many.candidates[0].artist.length === 80, 'at most 3 candidates, lengths capped');
  report(llm.sanitize({ kind: 'command', command: 'next', candidates: [{ title: 'x' }] }).candidates.length === 0, 'a command carries no songs');

  // ---------------------------------------------------------------- resolver: what may happen
  let n = 0;
  const T = (name, artist) => ({ id: `m${++n}`, uri: `spotify:track:m${n}`, name, artists: [{ name: artist }], album: { name, images: [] }, popularity: 80 });
  const CATALOG = [T('Bohemian Rhapsody', 'Queen'), T('Is This Real Life', 'Samoss'), T('The Sound of Silence', 'Simon & Garfunkel'), T('Hello', 'Adele')];
  const words = (s) => normalize(s).split(' ').filter(Boolean);
  async function search(q) {
    const f = q.match(/^track:"([^"]*)" artist:"([^"]*)"$/);
    if (f) return CATALOG.filter((t) => normalize(t.name).includes(normalize(f[1])) && normalize(t.artists[0].name).includes(normalize(f[2])));
    const qw = words(q);
    return CATALOG.filter((t) => qw.some((w) => words(t.name).includes(w)));
  }
  const LYR = { 'bohemian rhapsody|queen': 'is this the real life, is this just fantasy', 'hello|adele': 'hello from the other side' };
  const lyrics = { enabled: () => true, verify: async (song, line) => {
    const l = LYR[normalize(song.title) + '|' + normalize(song.artist || '')];
    return l === undefined ? null : normalize(l).includes(normalize(line));
  } };
  const fakeLlm = (answer) => ({ enabled: () => true, interpret: async () => answer });
  const run = (query, answer, extra = {}) => resolveSong(Object.assign({ query, alternatives: [], implicit: true }, extra), { search, llm: fakeLlm(answer), lyrics });
  const who = (r) => r.track ? `${r.action} ${r.track.name} — ${r.track.artists[0]}` : `${r.action} ${r.command || ''}[${(r.options || []).map((o) => o.name).join(', ')}]`;

  {
    const r = await run('skip this one and keep the playlist going', { kind: 'command', command: 'next', candidates: [] });
    report(r.action === 'reinterpret' && r.command === 'next', `not a song -> the app gets "next" to run through the rules (${who(r)})`);
    const again = await run('skip this one and keep the playlist going', { kind: 'command', command: 'next', candidates: [] }, { noReinterpret: true });
    report(again.action !== 'reinterpret', 'already an LLM reading -> no second reinterpret (no loops)');
    const song = await run('blah blah', { kind: 'command', command: 'play blah blah', candidates: [] });
    report(song.action !== 'reinterpret', `a "command" that is just another song search is ignored (${who(song)})`);
  }
  {
    const r = await run('which song has the line is this the real life', { kind: 'lyric', command: null, candidates: [{ title: 'Bohemian Rhapsody', artist: 'Queen' }] }, { implicit: false });
    report(r.action === 'play' && r.track.name === 'Bohemian Rhapsody' && r.source === 'llm', `LLM guess whose lyrics have the words plays (${who(r)})`);
  }
  {
    const r = await run('play the song that goes hello darkness my old friend', { kind: 'lyric', command: null, candidates: [{ title: 'Hello', artist: 'Adele' }] }, { implicit: false });
    report(r.action !== 'play' && !(r.options || []).some((o) => o.name === 'Hello'), `LLM guess whose lyrics lack the words is dropped (${who(r)})`);
  }
  {
    const r = await run('play the song that goes hello darkness my old friend', { kind: 'lyric', command: null, candidates: [{ title: 'The Sound of Silence', artist: 'Simon & Garfunkel' }] }, { implicit: false });
    report(r.action === 'choose' && r.options[0].name === 'The Sound of Silence', `LLM guess with unknown lyrics is offered, not played (${who(r)})`);
  }

  {
    // Owner's choice 2026-12-21: lyric lines only (the default).
    setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY });
    report(llm.useFor() === 'lyrics', 'default use: lyric lines only');
    setEnv({ IRIS_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: FAKE_KEY, IRIS_LLM_FOR: 'all' });
    report(llm.useFor() === 'all', 'IRIS_LLM_FOR=all opts in to commands too');
    delete process.env.IRIS_LLM_FOR;
    const calls = [];
    const lyricsOnly = (answer) => ({ enabled: () => true, useFor: () => 'lyrics', lyricTimeoutMs: () => 9000,
      interpret: async (text, opts) => { calls.push({ text, opts }); return answer; } });
    const go = (query, answer, implicit = true) => resolveSong({ query, alternatives: [], implicit }, { search, llm: lyricsOnly(answer), lyrics });
    const r1 = await go('skip this one and keep the playlist going', { kind: 'command', command: 'next', candidates: [] });
    report(calls.length === 0 && r1.action !== 'reinterpret', `lyrics-only: a missed command is not sent to the LLM (${who(r1)})`);
    const r2 = await go('which song has the line is this the real life', { kind: 'lyric', command: null, candidates: [{ title: 'Bohemian Rhapsody', artist: 'Queen' }] }, false);
    report(calls.length === 1 && calls[0].opts && calls[0].opts.timeout === 9000 && r2.action === 'play', `lyrics-only: a lyric line is sent, with the longer 9 s wait (${who(r2)})`);
    const r3 = await go('play the song that goes hello darkness my old friend', { kind: 'command', command: 'next', candidates: [] }, false);
    report(r3.action !== 'reinterpret', `lyrics-only: a "command" answer to a lyric line is ignored (${who(r3)})`);
  }

  {
    // Real-account check 2026-12-21: NXP's cover is named after the line and has the words.
    CATALOG.push(T('Hello Darkness My Old Friend', 'NXP'), T('The Sound of Silence - Acoustic Version', 'Simon & Garfunkel'));
    const line = 'hello darkness my old friend';
    LYR['hello darkness my old friend|nxp'] = line;
    LYR['the sound of silence|simon and garfunkel'] = line;
    const q = 'play the song that goes hello darkness my old friend';
    const go = (answer) => resolveSong({ query: q, alternatives: [], implicit: false },
      { search, lyrics, llm: { enabled: () => true, useFor: () => 'lyrics', lyricTimeoutMs: () => 9000, interpret: answer } });
    const guess = async () => ({ kind: 'lyric', command: null, candidates: [{ title: 'The Sound of Silence', artist: 'Simon & Garfunkel' }] });
    const a1 = await go(guess);
    report(a1.action === 'play' && a1.track.artists[0] === 'Simon & Garfunkel', `the original beats a confirmed cover named after the line (${who(a1)})`);
    const a2 = await go(async () => ({ kind: 'unknown', command: null, candidates: [], failed: '503' }));
    report(a2.action === 'play' && a2.track.artists[0] === 'NXP', `LLM busy -> the confirmed title match still plays (${who(a2)})`);
    const a3 = await go(async () => { throw new Error('boom'); });
    report(a3.action === 'play' && a3.track.artists[0] === 'NXP', `LLM error -> same (${who(a3)})`);
    delete LYR['the sound of silence|simon and garfunkel'];
    const a4 = await go(guess);
    report(a4.action === 'choose' && a4.options[0].artists[0] === 'Simon & Garfunkel' && a4.options.some((o) => o.artists[0] === 'NXP'),
      `LLM's song has unknown lyrics -> asks, with both offered (${who(a4)})`);
    const a5 = await go(async () => ({ kind: 'lyric', command: null, candidates: [{ title: 'Hello', artist: 'Adele' }] }));
    report(a5.action === 'play' && a5.track.artists[0] === 'NXP', `LLM's guess lacks the words -> the confirmed match stays (${who(a5)})`);
  }

  console.log(fails ? `\n${fails} LLM TEST(S) FAILED` : '\nALL LLM TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
