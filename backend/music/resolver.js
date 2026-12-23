'use strict';
/**
 * Song resolution pipeline:
 *   text -> parseSongRequest -> buildSearchQueries -> Spotify search (batched, parallel)
 *        -> filterTracks -> scoreTracks -> pickBestTrack (confidence gate)
 *        -> [optional LLM candidates -> same search/rank, stricter gate]
 *
 * Dependencies are injected (search, llm) so the whole pipeline runs offline in tests.
 */
const { parseSongRequest, buildSearchQueries } = require('./query');
const { filterTracks, scoreTracks, pickBestTrack } = require('./rank');
const { normalize } = require('./text');
const { extractIntent } = require('../../shared/intent');

const BATCH = 3;

function formatTrack(entry) {
  const t = entry.track;
  const imgs = (t.album && t.album.images) || [];
  return {
    uri: t.uri,
    id: t.id,
    name: t.name,
    artists: (t.artists || []).map((a) => a.name),
    album: t.album ? t.album.name : null,
    albumUri: t.album && t.album.uri ? t.album.uri : null,
    art: imgs.length ? imgs[0].url : null,
    score: Number(entry.score.toFixed(3))
  };
}

const label = (e) => `${e.track.name} — ${(e.track.artists || []).map((a) => a.name).join(', ')}`;

/** Runs queries in parallel batches until the gate says "play". */
async function searchAndRank(req, search, trace, lyricsOn) {
  const queries = buildSearchQueries(req);
  const first = { ...req, readings: req.readings.filter((r) => r.label !== 'asr_alt') };
  const pool = new Map(); // track id/uri -> { track, position }
  const dropped = [];
  let ranked = [];
  let decision = { action: 'not_found', confidence: 0, options: [] };
  let firstError = null;
  let anySucceeded = false;

  for (let i = 0; i < queries.length; i += BATCH) {
    const batch = queries.slice(i, i + BATCH);
    const results = await Promise.allSettled(batch.map((q) => search(q)));

    results.forEach((r, k) => {
      if (r.status !== 'fulfilled') {
        firstError = firstError || r.reason;
        trace.errors.push(`${batch[k]}: ${r.reason && r.reason.message}`);
        return;
      }
      anySucceeded = true;
      trace.queries.push({ q: batch[k], n: r.value.length });
      r.value.forEach((track, position) => {
        if (!track) return;
        const id = track.id || track.uri;
        const prev = pool.get(id);
        if (!prev || position < prev.position) pool.set(id, { track, position });
      });
    });

    const { kept, dropped: d } = filterTracks([...pool.values()].map((p) => p.track), req);
    const keptIds = new Set(kept.map((t) => t.id || t.uri));
    dropped.splice(0, dropped.length, ...d);
    const entries = [...pool.values()].filter((p) => keptIds.has(p.track.id || p.track.uri));
    // The recognizer's other readings count only when its first one finds no good match: "Kesariya"
    // with "quesaria" as another reading tied with the song "Que Sería" (real voice, 2026-12-23).
    ranked = scoreTracks(first, entries);
    decision = pickBestTrack(ranked, first);
    if (decision.action !== 'play') {
      ranked = scoreTracks(req, entries);
      decision = pickBestTrack(ranked, req);
    }
    // Confident: don't spend more round trips. Except for a lyric line (Phase 6): a cover
    // named after the hook wins the first batch, and the real song may only come later.
    if (decision.action === 'play' && !(req.lyric && lyricsOn)) break;
  }

  // Every Spotify call failed (logged out, network, rate limit): that's an error,
  // not "song not found" — reporting it as not-found hid auth problems.
  if (!anySucceeded && firstError) throw firstError;

  trace.dropped = dropped.slice(0, 5).map((d) => `${d.track.name} (${d.reason})`);
  trace.top = ranked.slice(0, 5).map((e) => ({
    track: label(e),
    score: Number(e.score.toFixed(3)),
    reading: e.details.reading,
    title: Number(e.details.titleSim.toFixed(2)),
    artist: e.details.artistSim === null ? null : Number(e.details.artistSim.toFixed(2)),
    prior: e.details.prior
  }));
  return { ranked, decision };
}

function dedupeOptions(list) {
  const seen = new Set();
  return list.filter((o) => (seen.has(o.uri) ? false : (seen.add(o.uri), true))).slice(0, 3);
}

function message(result) {
  const who = (t) => `${t.name} by ${t.artists.join(', ')}`;
  if (result.action === 'play') {
    return result.alternatives.length
      ? `Playing ${who(result.track)}. Not it? Say "option two" for ${who(result.alternatives[0])}.`
      : `Playing ${who(result.track)}.`;
  }
  if (result.action === 'reinterpret') return `Understood as "${result.command}".`;
  if (result.action === 'choose') {
    return 'Did you mean: ' + result.options.map((o, i) => `${i + 1}) ${who(o)}`).join(', ') + '? Say "option one", "two" or "three".';
  }
  if (result.reason === 'lyric_not_found') {
    return "I couldn't find a song with those words. Try a longer line, or the title or artist.";
  }
  if (result.reason === 'lyric_search_unavailable') {
    return "I can't search by lyrics yet. Tell me the song title or the artist.";
  }
  return "I couldn't find that song. Try saying the title and the artist.";
}

const LYRIC_CHECKS = 6;
const byArtist = (t, name) => t.artists.some((a) => normalize(a) === normalize(name));
const songKey = (t) => normalize(t.name) + '|' + normalize(t.artists[0] || '');

/**
 * Phase 6. The song search's top results for a lyric line, each checked against its real
 * lyrics (LRCLIB). -> a play/choose/not_found result, or null to leave things as they
 * were (lyrics service unreachable). Real-account check 2026-12-21: covers named after
 * the hook ("I Came in Like a Wrecking Ball — Mflex Sounds") rank above the real song and
 * often have no lyrics in LRCLIB, so:
 *   - exactly one song has the words: it plays;
 *   - several have the words (the song and its covers): ask, top 3;
 *   - none confirmed: songs with unknown lyrics are only OFFERED, never played;
 *   - every result lacks the words: "couldn't find a song with those words".
 */
async function lyricResult(req, ranked, deps, trace) {
  const picks = [];
  const seen = new Set();
  for (const e of ranked) {
    const t = formatTrack(e);
    if (seen.has(t.uri) || seen.has(songKey(t))) continue;
    seen.add(t.uri);
    seen.add(songKey(t));
    picks.push(t);
    if (picks.length >= LYRIC_CHECKS) break;
  }
  if (!picks.length) return null;
  const checks = await Promise.all(picks.map((t) =>
    deps.lyrics.verify({ title: t.name, artist: t.artists[0] }, req.lyric)
      .catch((err) => { trace.errors.push(`lyrics "${t.name}": ${err.message}`); return undefined; })));
  if (checks.every((c) => c === undefined)) return null; // LRCLIB down: keep the title search
  trace.lyrics = picks.map((t, i) => `${t.name} — ${t.artists[0]}: ${checks[i] === true ? 'has the words' : checks[i] === false ? 'not in lyrics' : checks[i] === undefined ? 'check failed' : 'no lyrics'}`);
  const yes = picks.filter((t, i) => checks[i] === true);
  const unknown = picks.filter((t, i) => checks[i] == null);
  if (yes.length === 1) {
    return { action: 'play', track: yes[0], alternatives: unknown.slice(0, 2), confidence: yes[0].score };
  }
  if (yes.length > 1) return { action: 'choose', options: yes.slice(0, 3), confidence: yes[0].score };
  if (unknown.length) return { action: 'choose', options: unknown.slice(0, 3), confidence: unknown[0].score };
  return { action: 'not_found', options: [], confidence: 0, reason: 'lyric_not_found' };
}

/**
 * resolveSong({ query, alternatives, implicit }, { search, llm, lyrics }) -> {
 *   action: 'play' | 'choose' | 'not_found',
 *   track?, alternatives?, options?, confidence, source, message, debug
 * }
 */
async function resolveSong(input, deps) {
  const started = Date.now();
  const { search, llm } = deps;
  const trace = { queries: [], errors: [] };

  const req = parseSongRequest(input.query, { alternatives: input.alternatives, implicit: input.implicit });
  const lyricsOn = !!(deps.lyrics && deps.lyrics.enabled());
  // Owner's choice 2026-12-21: by default only lyric lines go to the LLM (llm.useFor()).
  const llmOn = llm && llm.enabled && llm.enabled() && (req.lyric || !llm.useFor || llm.useFor() === 'all');
  // A lyric line always asks the LLM, alongside the title search so the waits don't add up.
  const early = llmOn && req.lyric && llm.interpret
    ? llm.interpret(input.query, llm.lyricTimeoutMs ? { timeout: llm.lyricTimeoutMs() } : undefined).catch(() => ({ kind: 'unknown', candidates: [] }))
    : null;
  let { decision, ranked } = await searchAndRank(req, search, trace, lyricsOn);
  let source = 'heuristic';

  let result;
  if (decision.action === 'play') {
    result = {
      action: 'play',
      track: formatTrack(decision.best),
      alternatives: decision.alternatives.map(formatTrack),
      confidence: decision.confidence
    };
  }

  // Phase 6: the title search's picks for a lyric line are checked against their real
  // lyrics (LRCLIB), so a look-alike title isn't played. IRIS_LYRICS=off skips this.
  if (req.lyric && lyricsOn) {
    const lyr = await lyricResult(req, ranked, deps, trace);
    if (lyr) {
      result = lyr;
      source = 'lyrics';
    }
  }

  // LLM fallback only when heuristics didn't reach "play" (or it's clearly a lyric).
  // Real-account check 2026-12-21: a cover named after the line ("Hello Darkness My Old
  // Friend — NXP") has the words too, so a confirmed title match doesn't skip the LLM,
  // which knows the original. If the LLM fails, the title match still plays.
  if (llmOn && (!result || result.action !== 'play' || req.lyric)) {
    const answer = early ? await early
      : llm.interpret ? await llm.interpret(input.query) : { kind: 'song', candidates: await llm.extract(input.query) };
    trace.llm = answer;
    // LLM step: "skip this one and keep the playlist going" is not a song. The model's
    // short command is re-read by the rules parser; only an intent the rules know, and
    // never another plain song search, is sent back for the app to carry out.
    if (answer.kind === 'command' && !input.noReinterpret && (!llm.useFor || llm.useFor() === 'all')) {
      const intent = extractIntent(answer.command);
      if (intent && intent.type !== 'unknown' && !(intent.type === 'play_song' && intent.intent === 'PLAY_TRACK')) {
        result = { action: 'reinterpret', command: answer.command, options: [], confidence: 0 };
        source = 'llm';
      }
    }
    const guesses = result && result.action === 'reinterpret' ? [] : (answer.candidates || []);
    const llmOptions = [];
    for (const g of guesses) {
      const gReq = parseSongRequest(g.artist ? `${g.title} by ${g.artist}` : g.title, {
        source: 'llm',
        hint: g
      });
      const gTrace = { queries: [], errors: [] };
      let r;
      try {
        r = await searchAndRank(gReq, search, gTrace);
      } catch (err) {
        trace.errors.push(`llm guess "${g.title}": ${err.message}`);
        continue;
      }
      trace.queries.push(...gTrace.queries.map((q) => ({ ...q, llm: true })));
      // Versions of one song ("- Acoustic Version") tie and give "choose". For a lyric line,
      // take the top one when it is by the artist the LLM named; its lyrics decide below.
      const top = r.decision.best || (r.decision.options || [])[0];
      const byGuess = !!(req.lyric && lyricsOn && top && g.artist && byArtist(formatTrack(top), g.artist));
      if ((r.decision.action === 'play' || byGuess) && (!result || result.action !== 'play' || req.lyric)) {
        const t = formatTrack(top);
        // A lyric line: the model's guess plays only if its real lyrics have the words.
        let ok = true;
        if (req.lyric && lyricsOn) {
          let v = await deps.lyrics.verify({ title: t.name, artist: t.artists[0] }, req.lyric).catch(() => null);
          // Spotify's title may carry a suffix LRCLIB doesn't know; try the plain song name.
          if (v !== true && v !== false && byGuess) v = await deps.lyrics.verify({ title: g.title, artist: g.artist }, req.lyric).catch(() => null);
          (trace.lyrics = trace.lyrics || []).push(`LLM ${t.name} — ${t.artists[0]}: ${v === true ? 'has the words' : v === false ? 'not in lyrics' : 'no lyrics'}`);
          if (v === false) continue;
          ok = v === true;
        }
        if (ok) {
          result = {
            action: 'play',
            track: t,
            alternatives: (r.decision.alternatives || r.decision.options || []).map(formatTrack).filter((o) => o.uri !== t.uri).slice(0, 2),
            confidence: r.decision.confidence
          };
          source = 'llm';
          break;
        }
        llmOptions.push(t);
        continue;
      }
      llmOptions.push(...(r.decision.options || []).map(formatTrack));
    }
    // The LLM names a different song but its lyrics are unknown, while a title match is
    // confirmed: can't tell the original from a cover, so ask.
    const unsure = source === 'lyrics' && result.action === 'play' && llmOptions.length
      && !llmOptions.some((o) => o.uri === result.track.uri);
    if ((!result || unsure || (result.action !== 'play' && result.action !== 'reinterpret')) && llmOptions.length) {
      const prior = unsure ? [result.track] : result && result.action === 'choose' ? result.options : decision.action === 'choose' && !req.lyric ? decision.options.map(formatTrack) : [];
      const options = dedupeOptions([...llmOptions, ...prior]);
      result = { action: 'choose', options, confidence: options[0].score };
      source = 'llm';
    }
  }

  if (!result) {
    if (decision.action === 'choose') {
      result = { action: 'choose', options: decision.options.map(formatTrack), confidence: decision.confidence };
    } else {
      result = { action: 'not_found', options: [], confidence: decision.confidence };
      if (req.lyric && !llmOn && !(deps.lyrics && deps.lyrics.enabled())) result.reason = 'lyric_search_unavailable';
      else if (req.lyric) result.reason = 'lyric_not_found';
    }
  }

  result.source = source;
  result.confidence = Number((result.confidence || 0).toFixed(3));
  result.message = message(result);
  result.debug = {
    ms: Date.now() - started,
    cleaned: req.cleaned,
    lyric: req.lyric,
    lyricFrom: req.lyricFrom || null,
    readings: req.readings.map((r) => `${r.label}: "${r.title.join(' ')}"${r.artist ? ` / artist "${r.artist.join(' ')}"` : ''}`),
    ...trace
  };
  return result;
}

module.exports = { resolveSong, formatTrack };
