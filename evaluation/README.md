# Iris evaluation dataset

`iris_queries.csv` is the scoreboard for Iris's request understanding. `npm run eval` runs every row through `shared/intent.js` and reports accuracy by intent, language, difficulty, category, source, split and pattern tag.

**It measures parser capability only.** There are no network or Spotify calls. A passing row means Iris *understood* the request, not that the right music played. Real playback is checked by hand on a Premium account (`docs/MANUAL_CHECKS.md`).

## Commands

```bash
npm run eval                        # all rows
npm run eval -- --split dev         # rows you may tune the parser against
npm run eval -- --split test        # held-out rows: report only, never tune against them
npm run eval -- --json out.json     # per-row results
npm run eval -- --check             # exit 1 if a row passing in baseline.json now fails
npm run eval -- --update-baseline   # re-snapshot baseline.json after an intended improvement
```

A row "passes" for `--check` when both `expected_intent` and `expected_type` match.

## Rows (222)

| source | rows | review status |
|---|---|---|
| `curated_synthetic_seed` | 100 | reviewed seed set |
| `iris_authored_expansion` | 100 | human reviewed 2026-12-20 |
| `phase0_coverage_expansion` | 22 | human reviewed 2026-12-20: shuffle/repeat, clarifying questions, negative constraints and the examples from the AI-integration vision |

Cleanup applied on 2026-12-20, starting from the uploaded `iris_all_200_queries.csv`:
- IRIS-093 repaired. An unquoted comma in "No, not that song" had shifted every column.
- IRIS-134 and IRIS-148 romanised from Devanagari, and their language changed to `hinglish`. The dataset is Romanised Hindi/Hinglish and English only, by decision.

## Columns

The original columns are unchanged: `id`, `query`, `language`, `difficulty`, `category`, `expected_intent`, `expected_type`, `expected_song_title`, `expected_artist`, `split`, `source`, `recording_status`, `notes`, `annotation_status`, `pattern_tags`.

Added in Phase 0 (blank means "not labelled"; slots are scored only where filled):

| column | values |
|---|---|
| `expected_album`, `expected_playlist` | free text; scored as contained in the parsed query/title |
| `expected_mood`, `expected_genre`, `expected_language`, `expected_activity`, `expected_era`, `expected_energy` | canonical keys from `LEXICON` in `shared/intent.js` (e.g. `chill`, `punjabi`, `workout`, `latest`, `upbeat`). Values not in the lexicon yet (`acoustic`, `instrumental`, `travel`, `rainy`) mark lexicon gaps. Several values are separated by `;` and any one counts as a match. |
| `expected_exclude` | `dimension:value`, e.g. `genre:bollywood`, `mood:sad`, `artist:Arijit Singh`, `artist:current` |
| `expected_reference` | what the request points at in the session: `currentTrack`, `lastTrack`, `currentArtist`, `currentAlbum`, `lastOptions`, `lastSuggestion`, `currentDiscovery` |
| `eval_split` | `dev` or `test`, **frozen 2026-12-20**. Stratified by category: within each category, the ~30% of rows with the lowest `sha1(id)` are `test`. Tune only against `dev`. |

Rows tagged "Assumes empty session context" expect a clarifying question because nothing in the conversation identifies the song.

New `expected_type` values proposed for Phase 3, not implemented yet: `shuffle_on`, `shuffle_off`, `repeat_track`, `repeat_context`, `repeat_off`, with intents `SHUFFLE_ON`, `SHUFFLE_OFF`, `REPEAT_TRACK`, `REPEAT_CONTEXT`, `REPEAT_OFF`.

## Label decisions (review of 2026-12-20: all labels kept as written)

- Multi-preference rows: primary intent follows activity > genre > mood. The slot columns carry the full meaning.
- IRIS-089 and IRIS-169 ("play that again") stay PLAY_CONTEXT (replay the last track), not RESTART_TRACK.
- IRIS-154 ("dil ibadat") and IRIS-161 ("phir le aaya dil") stay IDENTIFY_BY_LYRICS.
- IRIS-176 ("option number four") stays SELECT_OPTION; the executor decides what to do when only three options exist.

## Baseline (development @ 915ac78, 2026-12-20)

| set | intent | type |
|---|---|---|
| original 200 rows | 118/200 | 164/200 |
| all 222 rows | 123/222 (55%) | 173/222 (78%) |
| dev split | 82/155 (53%) | 118/155 (76%) |
| test split (held out) | 41/67 (61%) | 55/67 (82%) |

## After Phase 1 (2026-12-20)

| set | intent | type |
|---|---|---|
| original 200 rows | 189/200 | 195/200 |
| all 222 rows | 210/222 (95%) | 217/222 (98%) |
| dev split | 153/155 (99%) | 155/155 (100%) |
| test split (held out) | 57/67 (85%) | 62/67 (93%) |

The dev/test gap reflects rules written against dev failures. The held-out number is the honest one.

## After Phase 4 (2026-12-20)

Test split 58/67 intent (was 57/67), dev unchanged. The one new pass is IRIS-218 ("Now play more songs by that artist"). It is a held-out row, but it is also one of the example requests Atharwa set as a Phase 4 goal, so it was targeted on purpose. Read the +1 as "goal met", not as generalisation. IRIS-170 ("Wahi artist ka ek aur gaana") now plays the current artist (`PLAY_ARTIST` + `currentArtist`) but stays a miss against its `PLAY_CONTEXT` label.

Phase 4 measures context at the execution-plan level in `test/context.test.js`: 22/24 dataset context and clarify rows resolve correctly against fixed session states. The two misses are compound sentences (IRIS-171, IRIS-175), left for the LLM fallback.
