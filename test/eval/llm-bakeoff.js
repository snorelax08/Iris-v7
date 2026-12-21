'use strict';
/**
 * LLM bake-off: does the optional LLM help, and does it break anything?
 *
 *   npm run eval:llm                          (uses IRIS_LLM_PROVIDER / GEMINI_API_KEY from .env)
 *   npm run eval:llm -- --model gemini-3.1-flash-lite
 *   npm run eval:llm -- --fallback gemini-3.1-flash-lite   (used only when the main model stays busy)
 *
 * Needs a real key and internet (Gemini + LRCLIB), so it runs on your machine, not in CI.
 * No Spotify calls. Prints numbers only; writes evaluation/llm-bakeoff-<model>.json
 * (no key, no account data).
 *
 * A. Requests the rules send to song search (rules intent PLAY_TRACK). In the app the LLM
 *    is only asked when that search fails, so this is a worst case: every one is asked.
 *    - fixed:   expected something else, LLM's command gives the right intent
 *    - broken:  expected a song, LLM turned it into a command   (must be 0 to switch on)
 *    Control commands the rules already understand never reach the LLM, so they can't regress.
 * B. Lyric rows: is the expected song in the LLM's top 1 / top 3, and do its real
 *    lyrics (LRCLIB) contain the words?
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { parseCsv } = require('./csv');
const { extractIntent } = require('../../shared/intent');
const { extractLyric, verifyLyric } = require('../../backend/music/lyrics');
const { normalize } = require('../../backend/music/text');

const argv = process.argv.slice(2);
const mi = argv.indexOf('--model');
if (mi >= 0) process.env.IRIS_LLM_MODEL = argv[mi + 1];
if (!process.env.IRIS_LLM_PROVIDER && process.env.GEMINI_API_KEY) process.env.IRIS_LLM_PROVIDER = 'gemini';
process.env.IRIS_LLM_DAILY_MAX = process.env.IRIS_LLM_DAILY_MAX || '1000';
const llm = require('../../backend/music/llm');

if (!llm.enabled()) {
  console.log('LLM is off: set IRIS_LLM_PROVIDER=gemini and GEMINI_API_KEY in .env first.');
  process.exit(1);
}
const MODEL = process.env.IRIS_LLM_MODEL || (llm.providerName() === 'gemini' ? llm.DEFAULT_GEMINI_MODEL : 'default');
const DELAY = parseInt(process.env.IRIS_BAKEOFF_DELAY_MS || '4500', 10); // stay under free-tier per-minute limits
// SEBAS run 2026-12-21: Gemini answered 503 "high demand" and took over 2.5 s. The eval waits
// longer and retries (the app does not: a voice command can't wait). The latency it reports
// is per successful call, so judge speed by the median, not by the retries.
const fi = argv.indexOf('--fallback');
const CALL = { timeout: parseInt(process.env.IRIS_BAKEOFF_TIMEOUT_MS || '15000', 10), retries: 3, backoffMs: 3000,
  fallbackModel: fi >= 0 ? argv[fi + 1] : undefined };
const ask = (q) => llm.interpret(q, CALL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rows = parseCsv(fs.readFileSync(path.join(__dirname, '..', '..', 'evaluation', 'iris_queries.csv'), 'utf8').replace(/^\uFEFF/, ''));
// Whole words only: "Safar" was counted as "Safarnama" in the 2026-12-21 run.
const sameTitle = (a, b) => { const x = ` ${normalize(a)} `; const y = ` ${normalize(b)} `; return !!x.trim() && !!y.trim() && (x.includes(y) || y.includes(x)); };

(async () => {
  console.log(`LLM bake-off: provider ${llm.providerName()}, model ${MODEL}, ${DELAY} ms between calls\n`);
  const out = { model: MODEL, when: new Date().toISOString(), a: [], b: [] };
  let errors = 0;

  // A first call that must work, so a bad key or model doesn't waste 80 calls.
  const ping = await ask('bhai agla gaana laga do yaar please');
  if (ping.failed) {
    console.log('The first test call failed (see the [Iris:llm] line above: key, model name or rate limit). Stopping.');
    console.log('A 404 about the model means Google retired it: try another with  npm run eval:llm -- --model gemini-3.1-flash-lite');
    process.exit(1);
  }

  // ---------------------------------------------------------------- A
  const toLlm = rows.filter((r) => extractIntent(r.query).intent === 'PLAY_TRACK');
  const lyricIds = new Set(rows.filter((r) => r.category === 'lyrics').map((r) => r.id));
  let fixed = 0, broken = 0, missedBefore = 0;
  const msA = [];
  for (const r of toLlm) {
    const t0 = Date.now();
    const ans = await ask(r.query);
    if (ans.failed) {
      errors++;
      out.a.push({ id: r.id, split: r.eval_split, query: r.query, expected: r.expected_intent, failed: ans.failed });
      console.log(`A ${r.id} [${r.eval_split}] SKIP   "${r.query}" -> call failed after retries (${ans.failed}); not counted`);
      await sleep(DELAY);
      continue;
    }
    msA.push(Date.now() - t0);
    let final = 'PLAY_TRACK';
    if (ans.kind === 'command') {
      const i = extractIntent(ans.command);
      if (i.type !== 'unknown' && i.intent !== 'PLAY_TRACK') final = i.intent;
    } else if (ans.kind === 'lyric') final = 'IDENTIFY_BY_LYRICS';
    const expectedSong = r.expected_intent === 'PLAY_TRACK';
    if (!expectedSong) missedBefore++;
    let verdict = '';
    if (!expectedSong && final === r.expected_intent) { fixed++; verdict = 'FIXED'; }
    if (expectedSong && ans.kind === 'command' && final !== 'PLAY_TRACK') { broken++; verdict = 'BROKEN'; }
    out.a.push({ id: r.id, split: r.eval_split, query: r.query, expected: r.expected_intent, kind: ans.kind, command: ans.command, final, verdict, model: ans.model || MODEL });
    console.log(`A ${r.id} [${r.eval_split}] ${verdict.padEnd(6)} "${r.query}" -> ${ans.kind}${ans.command ? ` "${ans.command}"` : ''}${ans.candidates.length ? ` (${ans.candidates.map((c) => c.title).join(' | ')})` : ''} => ${final} (expected ${r.expected_intent})`);
    await sleep(DELAY);
  }

  // ---------------------------------------------------------------- B
  let top1 = 0, top3 = 0, confirmed = 0, nB = 0;
  for (const r of rows.filter((x) => lyricIds.has(x.id) && x.expected_song_title)) {
    const ans = await ask(r.query);
    if (ans.failed) {
      errors++;
      console.log(`B ${r.id} SKIP "${r.query}" -> call failed after retries (${ans.failed}); not counted`);
      await sleep(DELAY);
      continue;
    }
    nB++;
    const c = ans.candidates;
    const at = c.findIndex((x) => sameTitle(x.title, r.expected_song_title));
    if (at === 0) top1++;
    if (at >= 0 && at < 3) top3++;
    const line = extractLyric(r.query);
    let v = null;
    if (at >= 0 && line) v = await verifyLyric({ title: c[at].title, artist: c[at].artist }, line.lyric).catch(() => null);
    if (v === true) confirmed++;
    out.b.push({ id: r.id, query: r.query, expected: r.expected_song_title, candidates: c, rank: at + 1, lyricsConfirm: v });
    console.log(`B ${r.id} "${r.query}" -> ${c.map((x) => `${x.title} — ${x.artist}`).join(' | ') || '-'} ${at >= 0 ? `HIT@${at + 1}` : 'miss'}${v === true ? ', lyrics confirm' : v === false ? ', lyrics DO NOT confirm' : ''}`);
    await sleep(DELAY);
  }

  msA.sort((x, y) => x - y);
  const p = (q) => msA.length ? msA[Math.min(msA.length - 1, Math.floor(q * msA.length))] : 0;
  const pct = (x, n) => `${x}/${n} (${n ? Math.round((100 * x) / n) : 0}%)`;
  console.log(`\n=== Summary: ${llm.providerName()} ${MODEL} ===`);
  console.log(`A. Rules' song searches sent to the LLM: ${toLlm.length}`);
  console.log(`   rules misses fixed:            ${pct(fixed, missedBefore)}`);
  console.log(`   real songs turned into commands (must be 0): ${broken}`);
  console.log(`   latency median ${p(0.5)} ms, 90th percentile ${p(0.9)} ms (includes retries when Google was busy)`);
  console.log(`   calls that failed even after retries (not counted above): ${errors}`);
  if (errors > 0.1 * (toLlm.length + nB)) console.log('   !! More than 10% of calls failed: Google was overloaded. Rerun later before trusting these numbers.');
  console.log(`B. Lyric rows with a known song: ${nB}`);
  console.log(`   expected song top 1: ${pct(top1, nB)}, top 3: ${pct(top3, nB)} (plan target: top 3 >= 80%, top 1 >= 60%)`);
  console.log(`   LRCLIB confirms the line in the guessed song: ${pct(confirmed, nB)}`);
  out.summary = { failedCalls: errors, fixed, missedBefore, broken, sentToLlm: toLlm.length, top1, top3, confirmed, lyricRows: nB, medianMs: p(0.5), p90Ms: p(0.9), failed: errors };
  const file = path.join(__dirname, '..', '..', 'evaluation', `llm-bakeoff-${MODEL.replace(/[^a-z0-9.-]/gi, '_')}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nPer-row results: ${path.relative(process.cwd(), file)}`);
})();
