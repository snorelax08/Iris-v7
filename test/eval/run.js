'use strict';
/**
 * Dataset evaluation for the intent parser (Phase 0).
 *
 *   npm run eval                          -> report on every row
 *   npm run eval -- --split dev           -> only the dev split (tune against this)
 *   npm run eval -- --split test          -> only the held-out split (report, never tune)
 *   npm run eval -- --json out.json       -> also write per-row results
 *   npm run eval -- --check               -> exit 1 if any row that passes in
 *                                            evaluation/baseline.json now fails
 *   npm run eval -- --update-baseline     -> rewrite evaluation/baseline.json
 *
 * Measures PARSER CAPABILITY ONLY: shared/intent.js extractIntent(), no network, no
 * Spotify. A pass here does not mean the request plays correctly (see docs/MANUAL_CHECKS.md).
 */
const fs = require('fs');
const path = require('path');
const { extractIntent } = require('../../shared/intent');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'evaluation', 'iris_queries.csv');
const BASELINE = path.join(ROOT, 'evaluation', 'baseline.json');
const PREF_DIMS = ['mood', 'genre', 'language', 'activity', 'era', 'energy'];

// ------------------------------------------------------------------ args

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const split = opt('--split') || 'all';
const jsonOut = opt('--json');
const check = argv.includes('--check');
const updateBaseline = argv.includes('--update-baseline');

// ------------------------------------------------------------------ csv (RFC 4180, no dependency)

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body
    .filter((r) => r.length > 1)
    .map((r) => {
      if (r.length !== header.length) throw new Error(`CSV row has ${r.length} fields, expected ${header.length}: ${r.join(',')}`);
      return Object.fromEntries(header.map((h, i) => [h, r[i]]));
    });
}

// ------------------------------------------------------------------ scoring

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const values = (s) => String(s || '').split(';').map((v) => v.trim()).filter(Boolean);

// "Punjabi" is both a genre and a language in the lexicon; either reading satisfies a
// language label, because the parser keeps only one dimension per term.
function prefHit(dim, expected, prefs) {
  const want = values(expected);
  if (want.includes(prefs[dim])) return true;
  return dim === 'language' && want.includes('punjabi') && prefs.genre === 'punjabi';
}

function slotResults(row, p) {
  const prefs = p.preferences || {};
  const out = {};
  for (const dim of PREF_DIMS) {
    const exp = row['expected_' + dim];
    if (exp) out[dim] = prefHit(dim, exp, prefs);
  }
  const text = norm([p.query, p.entities && p.entities.title].join(' '));
  if (row.expected_album) out.album = text.includes(norm(row.expected_album));
  if (row.expected_playlist) out.playlist = text.includes(norm(row.expected_playlist));
  if (row.expected_reference) out.reference = (p.references || []).includes(row.expected_reference);
  // The parser has no exclusion slot yet; scored so the gap is visible.
  if (row.expected_exclude) out.exclude = Array.isArray(p.exclude) && p.exclude.length > 0;
  return out;
}

function evaluate(row) {
  const p = extractIntent(row.query);
  const slots = slotResults(row, p);
  const titleOk = row.expected_intent === 'PLAY_TRACK' && row.expected_song_title
    ? norm(p.query).includes(norm(row.expected_song_title))
    : null;
  return {
    id: row.id,
    query: row.query,
    expected_intent: row.expected_intent,
    got_intent: p.intent,
    expected_type: row.expected_type,
    got_type: p.type,
    intent_ok: p.intent === row.expected_intent,
    type_ok: p.type === row.expected_type,
    title_ok: titleOk,
    slots: slots,
    query_out: p.query || '',
    preferences: p.preferences || {},
    confidence: p.confidence
  };
}

// ------------------------------------------------------------------ report

const pct = (a, n) => (n ? `${a}/${n} (${Math.round((100 * a) / n)}%)` : '-');

function table(title, rows, results, keyFn) {
  const groups = new Map();
  rows.forEach((row, i) => {
    for (const k of keyFn(row)) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(results[i]);
    }
  });
  console.log(`\n### ${title}\n\n| ${title} | n | intent | type |\n|---|---|---|---|`);
  [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .forEach(([k, rs]) => {
      const n = rs.length;
      console.log(`| ${k} | ${n} | ${pct(rs.filter((r) => r.intent_ok).length, n)} | ${pct(rs.filter((r) => r.type_ok).length, n)} |`);
    });
}

function main() {
  const all = parseCsv(fs.readFileSync(DATA, 'utf8').replace(/^\uFEFF/, ''));
  const rows = split === 'all' ? all : all.filter((r) => r.eval_split === split);
  if (!rows.length) throw new Error(`No rows for split "${split}"`);
  const results = rows.map(evaluate);

  const n = results.length;
  const intentOk = results.filter((r) => r.intent_ok).length;
  const typeOk = results.filter((r) => r.type_ok).length;
  const titled = results.filter((r) => r.title_ok !== null);

  console.log(`# Iris parser evaluation (capability only, no Spotify) — split: ${split}\n`);
  console.log(`| metric | result |\n|---|---|`);
  console.log(`| intent correct | ${pct(intentOk, n)} |`);
  console.log(`| legacy type correct | ${pct(typeOk, n)} |`);
  console.log(`| PLAY_TRACK title kept in query | ${pct(titled.filter((r) => r.title_ok).length, titled.length)} |`);

  const slotTotals = {};
  for (const r of results) {
    for (const [k, ok] of Object.entries(r.slots)) {
      slotTotals[k] = slotTotals[k] || [0, 0];
      slotTotals[k][0] += 1;
      if (ok) slotTotals[k][1] += 1;
    }
  }
  console.log(`\n### slots (rows with a label only)\n\n| slot | correct |\n|---|---|`);
  for (const [k, [m, ok]] of Object.entries(slotTotals)) console.log(`| ${k} | ${pct(ok, m)} |`);

  table('expected_intent', rows, results, (r) => [r.expected_intent]);
  table('language', rows, results, (r) => [r.language]);
  table('difficulty', rows, results, (r) => [r.difficulty]);
  table('category', rows, results, (r) => [r.category]);
  table('source', rows, results, (r) => [r.source]);
  if (split === 'all') table('eval_split', rows, results, (r) => [r.eval_split]);
  table('pattern_tag', rows, results, (r) => (r.pattern_tags ? r.pattern_tags.split(';') : ['(none)']));

  const conf = {};
  for (const r of results.filter((x) => !x.intent_ok)) {
    const k = `${r.expected_intent} -> ${r.got_intent}`;
    conf[k] = (conf[k] || 0) + 1;
  }
  console.log('\n### top confusions\n');
  Object.entries(conf).sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log(`- ${v} × ${k}`));

  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 1));

  const passing = (r) => r.intent_ok && r.type_ok;
  if (updateBaseline) {
    if (split !== 'all') throw new Error('--update-baseline needs every row (omit --split)');
    const snap = {};
    for (const r of results) snap[r.id] = { intent_ok: r.intent_ok, type_ok: r.type_ok };
    fs.writeFileSync(BASELINE, JSON.stringify(snap, null, 1) + '\n');
    console.log(`\nWrote ${path.relative(ROOT, BASELINE)} (${n} rows).`);
  }

  if (check) {
    const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    const regressions = results.filter((r) => base[r.id] && base[r.id].intent_ok && base[r.id].type_ok && !passing(r));
    const fixes = results.filter((r) => base[r.id] && !(base[r.id].intent_ok && base[r.id].type_ok) && passing(r));
    console.log(`\n### baseline check\n\n${fixes.length} newly passing, ${regressions.length} regressed.`);
    regressions.forEach((r) => console.log(`REGRESSED ${r.id} "${r.query}": ${r.expected_intent}/${r.expected_type} -> ${r.got_intent}/${r.got_type}`));
    if (regressions.length) process.exit(1);
  }
}

main();
