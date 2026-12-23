# Changelog

## Unreleased — licence (2026-12-24)

- Iris is released under the MIT License (`LICENSE`). The README lists what it does not cover: the Spotify name and logo, and the Anek Latin font (SIL Open Font License).

## Unreleased — wake word (2026-12-23)

No new packages, keys or scopes. Tested offline with fakes and in two real voice tests; the changes made after the second one are not tested by voice yet.

- "Iris, pause" said again and again with no reaction (real log): Chrome's recognizer had gone silent and Iris waited 25 s before replacing it. If the microphone hears a voice over the music and no words come within 4 s, it is replaced now, at most once in 15 s. If "Iris" had already been heard, the retry needs only the command. Works only with the echo-cancelled microphone (flags `echoCancel`, `earlyDuck`).
- Commands spoken while Iris was already listening counted as "voices without Iris", and three of those switched the early lowering off for a minute. They no longer count.
- When Chrome's final text loses "Iris", its other readings are searched for the command too, and the debug panel lists them.
- On-device speech recognition (Chrome 139+, flag `localSpeech`): the help drawer offers a one-time download, and Iris then uses it by itself, told to expect "Iris". In the baseline with computer voices over made-up music it got 12 of 12 commands right, online recognition 3 of 12. Without the download, if it fails, or if it stops three times in a row without a word (a damaged download did this), online recognition is used as before. A real voice test (2026-12-23) got "Iris, pause" 2 of 5 times and wrote Kesariya as "case area", so:
- With on-device recognition, online recognition listens to the same microphone beside it (flag `secondEar`), renewed every 20 s. Fixed commands run on whichever hears them first; a song name waits up to 2 s for the online words, which count only with "Iris" in them or if they sound like the on-device ones (they were sometimes the singing). Not tested with a real voice yet.
- "Pause pause" is "pause".
- "Iris pause" heard while you speak counts even if Chrome's final text is only "Iris" or never comes. "Eres" counts as "Iris". "Quesaría" is one word, no longer "quesar a".
- "Iris" in the middle of a sentence needs a clear command after it. "I love Irish music so much" used to search for "music so much". The price: over singing that Chrome also wrote down, "Iris, Kesariya" needs "play".
- Second real voice test (2026-12-23): "Iris, pause" in one go works every time; "Iris", wait, "Pause" and Hindi names do not yet. "A iris" counts as "Iris", and "ganaroko", "canaruko", "gana rupo" or "ghana rocco" after it is "gaana roko". With on-device recognition the music goes down only for "Iris", not for every voice.
- Replay of 24 recordings of a real voice (2026-12-23): after "Iris" and a wait, no English recognizer wrote anything for "Pause", and "Kesariya" and "Tum Hi Ho" came out as "quesaria" and "tu mio" in all of them. The Hindi recognizer reacted to every "Pause" and wrote the names right most of the time. So the online recognizer beside the on-device one now listens in Hindi, and `hindi.js` turns its text into Latin letters. The on-device words go along as another reading, for English titles.
- The same recordings through that version: 14 of 21 right, twice (8 of 21 before). From what was left: "वायरस", "RS" or "Paris" counts as "Iris" when a clear command follows, "gana rupo" is no longer dropped when the final text loses "Iris", "pause pause" is a clear command everywhere, and Hindi words that arrive before the on-device ones are used.
- Found by replaying again: the online recognizer was meant to be renewed every 20 s, but each restart of the on-device one cancelled that, so one session ran on until it went silent. A command that Hindi heard first could make the on-device recognizer ignore the next one, or send "pause pause" to the song search.
- Third real voice test (2026-12-23, evening): all commands worked over music; Iris woke once during ordinary talk. On-device recognition writes "Vision Rx" as "vision iris" for a moment. A bare "Iris" with more than five letters before it now wakes only if it is still there in the final text, the end of a longer Hindi result no longer counts as a new sentence, and a sentence that was already under way is not taken as the command. The debug panel shows the words that woke her.
- Code review of this change (2026-12-24), reproduced and fixed with fakes only: after the online session ended by itself, its first words were taken for those of the last command, so "Kesariya" could be "case area" again; a microphone slower than 250 ms at page load left Iris without echo cancelling and the Hindi listener; online words more than 1.5 s late ran the command a second time; "pause pause" heard only online went to the song search.
- Song search: the recognizer's other readings count only when its first one finds no good match. "Kesariya" with "quesaria" as another reading tied with "Que Sería".
- New `evaluation/wake/`: a repeatable wake word baseline in real Chrome (see its README).
- `evaluation/wake/record.html` records your own voice for that baseline. The recordings stay on your computer.

## Unreleased — new design "Wide awake" (2026-12-22)

No new packages, keys or scopes. Backend, parser and search are untouched; voice changes only how the microphone is opened and restarted. Tested offline with fakes; `docs/MANUAL_CHECKS.md` ("Wide awake") still needs a real account, microphone and graphics card.

- A 3D eye fills the page (`eye.js`, WebGL2, no library). It blinks between songs, opens wide to listen, looks at the options, half shuts on pause and shuts with the microphone. The 2D eye stays as the fallback.
- The page takes its colours from the album cover (`palette.js`).
- The song name is the biggest thing on the page and fits any length (`fit()` in `stage.js`). Your words appear there while you speak.
- New buttons: shuffle, log out, and a progress bar you can drag. New `SpotifyController.seek(ms)`; `restart()` now uses it.
- The listen, microphone, full screen, help and log out buttons are icons in the top bar. Recent commands and example phrases moved into the help drawer. The volume slider is behind the speaker button on phones.
- New icon and favicon ("Sound iris"). Anek Latin font, served from `frontend/fonts/` (SIL Open Font License). Spotify logo that links to the song.
- Smoother listening: sizing the big words re-measured them 40 times on every update, a quarter of the page's time while you spoke. It now skips updates that change nothing and tries fewer sizes while you speak. The 3D eye holds about 30 frames a second while listening, and draws fewer pixels on a weak graphics card at any time.
- The music goes down as soon as a voice is heard over it, not a second later when "Iris" is recognised (`voicelevel.js`, flag `earlyDuck`). Without "Iris" it comes back after 2.5 s, and after three such dips in a row it stops guessing for a minute (not when the third one was "Iris"). The loudness limits are set from made-up sound and need a real room.
- Hindi word order for starting the music: "gaana chalu karo", "gaana wapas chalu karo", "gaana chalao", "wapas chalu karo" resume instead of searching for songs called "gana" (a real log played "Virus Corona"). "Agla gaana chalu karo" is next. "Gaana ruko" and "gaane ko roko" pause, so a misheard "ganon ko" with "gano ruko" as another reading pauses too. "Kesariya chalu karo" is still a song.
- "Iris, pause" heard as "pose", "paul", "caused" or "response" now pauses instead of playing a song by that name, also when only another reading sounds like it ("falls" with "pauls"), and a lone word or two gives way to a control Chrome offered as another reading (`IrisContext.misheard`), unless that reading only dropped a word: "next semester" with "next" stays a song. "Play pose" and "play falls" still play those songs.
- Iris listens through a microphone track with echo cancelling, which takes the browser's own music out (flag `echoCancel`, Chrome and Edge 135+). The recognizer's own microphone has none: a real log at 70% volume showed minutes without a word. It falls back to that microphone when a track is refused or not available. Muting lets go of the track. Real Chrome accepts the track; how much better it hears is not measured yet.
- Iris no longer goes deaf when Chrome's speech recognizer gets stuck. It used to retry the same stuck one until the page was reloaded; now it makes a new one after 25 s without any event, or after three refused starts.
- The debug panel now says why Iris hears nothing: sound or speech detected, `no-speech`, `aborted`, or `network` (once each until words arrive).
- Removed: `style.css`, `polish.css`, the progress ring and its `arc` flag, the glass dock.
- Tests: new `test/palette.test.js` and `test/smoke/page.js`; `npm run smoke -- page` runs one smoke file. Four older smoke checks changed because the page did: "app visible" looks at the microphone button, "eye square" measures the tappable eye, and "iris is drawn" reads a real screenshot.

## Unreleased — small bug pass (2026-12-22)

No new dependencies or scopes. Tested offline with fakes; the voice table in `docs/MANUAL_CHECKS.md` ("Small bug pass") still needs a real mic and account.

What Iris understands (parser):
- Volume: numbers as words ("volume fifty"), "turn it up to 80" sets 80, "volume up by 20" moves 20 (it always moved 15).
- "play rap god", "play party in the usa", "play country roads", "play like a prayer", "play hold on" are songs, not a genre mix, a "similar to" request or a pause. "play rap" and "play punjabi songs/hits" are still mixes.
- "play kesariya song" is a song and "play arijit singh song" is the singer: the server checks whether Spotify's songs for the name are mostly by that name (`orTitle` in `/api/collection`).
- "play new songs" no longer looks for an artist called "New". "play a song" resumes like "play some music". "cancel" / "never mind" do nothing instead of searching. "nahi" alone is "no". "start from beginning" restarts.

App:
- Next, previous, previous went forward again; it now keeps going back.
- "Option two" with nothing to pick from asks instead of searching for those words; "option four" of three says there are only 3.
- "... isn't playing yet" was replaced straight away by "Playing ...". An old request's "Search failed" could replace a newer result. The "Say option two" hint came back after the options had expired.
- Signed out while the page is open (for example after a server restart): Iris says so instead of "Search failed". A dead sign-in on load no longer stays on "Connecting the Spotify player", and if Spotify rejects the saved sign-in it is forgotten, so a reload shows Connect Spotify. A failed or cancelled Spotify login shows a message.

Tests: new `test/auth.test.js` and `test/smoke/bugfixes.js`, more rows in matching, context and collections.

## Unreleased — AI integration, LLM step (optional Gemini fallback)

No new dependencies. Off unless `IRIS_LLM_PROVIDER` and a key are set (Gemini free tier chosen by the owner, 2026-12-21).

- `backend/music/llm.js`: provider layer (`none` | `gemini` | `anthropic`), one JSON answer per request: a short command, song guesses, or "unknown". Output is validated (known kinds only, max 3 songs, capped lengths). Never throws; errors, rate limits and a daily budget (`IRIS_LLM_DAILY_MAX`) fall back to the rules. Answers are cached. Keys are only read from the environment and never logged.
- Resolver: asked only when the song search fails (or for a lyric line). A command ("skip this one and keep the playlist going" -> "next") is re-read by the rules parser and sent back as `reinterpret`; the app runs it once (no loops). A command that is just another song search is ignored. Song guesses for a lyric line play only if LRCLIB confirms the words; unknown lyrics are offered, not played.
- Default model `gemini-3.5-flash-lite` (SEBAS check 2026-12-21: 2.5 models are no longer available to new keys; Flash-Lite's own "minimal" thinking is kept). `IRIS_LLM_MODEL` overrides it.
- Busy provider (SEBAS bake-off 2026-12-21: Gemini 503 "high demand" and >2.5 s): a failed call is now marked `failed` (not confused with "the model didn't know") and isn't cached. The bake-off waits up to 15 s, retries 3 times with backoff, can use `--fallback <model>`, and leaves failed calls out of its numbers. The app still makes one quick try (`IRIS_LLM_FALLBACK_MODEL` optional).
- Bake-off on SEBAS (2026-12-21, gemini-3.5-flash-lite): lyric rows 16/17 right first guess (target was 80% in the top 3); missed commands 4/9 fixed but 1 real song turned into a command, median 5 s. Owner's decision: lyric lines only. New `IRIS_LLM_FOR` (default `lyrics`; `all` opts in to commands) and `IRIS_LLM_LYRIC_TIMEOUT_MS` (default 9000).
- Hinglish lyric requests: "woh konsa gaana tha <words>" (also kaunsa / kaun sa, song, "woh gaana konsa tha", "... karke tha") is read as "the song that goes ...". "ye konsa gaana hai", "... jo abhi baj raha tha" and "... arijit ka" are not.
- Bake-off rows checked: the one song turned into a command is IRIS-026 "Shayad Arijit ka gaana chala" (the song "Shayad", read as "maybe"). The scorer also counted "Safar" as "Safarnama" (IRIS-160) and "Dil Ibadat" as a miss for "Dil Ibaadat" (IRIS-154); titles are now compared by whole words.
- Real-account fix (2026-12-21): "hello darkness my old friend" played NXP's cover, because a title match whose lyrics have the words skipped the LLM. A lyric line now always asks the LLM, in parallel with the title search, and its song wins if its lyrics have the words. If its lyrics are unknown Iris asks; if the LLM fails or is wrong, the title match plays as before.
- Debug log: says when Chrome's final text is shorter than what it heard while you spoke, and "check failed" (LRCLIB error) is no longer shown as "no lyrics".
- `test/llm.test.js` (offline, mocked provider). `npm run eval:llm`: bake-off on the dataset with a real key (fixed misses, real songs wrongly turned into commands, lyric top 1/top 3, latency).

## Unreleased — AI integration, Phase 6 (find a song by its lyrics)

No new dependencies, no keys, no new scopes. One new outside service: LRCLIB (free, no key; `IRIS_LYRICS=off` turns it off).

- `backend/music/lyrics.js`: pulls the remembered words out of the sentence ("woh gaana jisme X aata hai", "whose chorus says X", "something like X, I think it's from Aashiqui 2") and drops request words around them. 15/15 dataset lyric rows with a lyric cue give the right words.
- Spike (2026-12-21): LRCLIB's free-text search matches titles, not lyric text, and is full of covers named after the hook, so it is not used to find candidates. Its lyrics are used to CHECK candidates: the right song was confirmed for 13/14 dataset rows, and a wrong song was confirmed 0/14 times.
- Resolver: for a lyric request, the song search's top picks are checked against their lyrics. One with the words plays; several ask; a look-alike title without the words is never played or offered; a song LRCLIB doesn't have is kept only if its title is the line. LRCLIB down = the old behaviour.
- Real-account fix (2026-12-21): hook-named covers with no lyrics in LRCLIB ("I Came in Like a Wrecking Ball — Mflex Sounds", "Hello Darkness My Old Friend — NXP", "IS THIS REAL LIFE — samoss") were played. Now the top 6 search results are checked (the search no longer stops early for a lyric line), only a song whose lyrics have the words can play, several such songs means Iris asks, and unchecked songs are only offered. "plate" (Chrome's "play it") is dropped from the line.
- Limit: lines that aren't in the title (Bohemian Rhapsody, The Sound of Silence) can't be found yet; Iris says so instead of guessing. The LLM step will supply candidates, and they will go through the same lyric check.
- `test/lyrics.test.js` (offline, mocked LRCLIB + Spotify). Real-account table in `docs/MANUAL_CHECKS.md`.

## Unreleased — AI integration, Phase 5 (discovery by mood, genre, language, activity)

No new dependencies, no new scopes.

- `POST /api/discover` (`backend/music/discovery.js`): Spotify closed Recommendations, Related Artists and Artist Top Tracks to apps like Iris, so a request becomes several narrow searches: user-made playlists matching the words (their songs are readable again since Spotify's Dec 2026 change; Spotify's own editorial lists are skipped), songs by seed artists from `backend/music/discovery-seeds.json` (hand-made, tagged by language, genre, mood, energy and era), and one keyword track search.
- The queue: up to 20 songs, at most 2 per artist, duplicates dropped, sources interleaved, era filtered by release year, excluded artists and genres kept out. It plays as a plain list (`SpotifyController.playUris`) so next/previous walk it, and is confirmed against player state.
- Exclusions: "not too sad", "not the usual Bollywood" (keeps Hindi), and new "Arijit ke alawa" / "except X" / "without X" (artist).
- "Something like The Weeknd", "more songs like this" (current artist), "same vibe, but a different singer" (last discovery minus the current singer), and refinements ("more upbeat") reuse the last request.
- Parser: "indie Hindi songs" is indie in Hindi (Bollywood used to swallow the genre); "similar to this" refers to the song playing.
- Real-account fixes (2026-12-20, from Chrome en-IN transcripts): "Arijit ke alawa" also as alava/ilava/elawa/aalawa/kalawa/"ko chhod ke", and an exclusion makes it a discovery request even when "kuch" is dropped or written "kutch"; "sim bhai"/"same bhai ... different singer" = "same vibe ... different singer"; "place a beat" = "play upbeat"; "chalo"/"jalao" are filler. Not changed: "please add happy songs" (Chrome's first guess; the alternative "play sad happy" is only used for song lookups).
- `test/discovery.test.js`: all 39 dataset discovery rows plan a search that keeps their parsed slots and labelled exclusions (39/39); mock-catalog checks for variety, duplicates, editorial playlists, era and 401. 9 new smoke checks (183/183). A 12-request rating sheet is in `docs/MANUAL_CHECKS.md`.

## Unreleased — AI integration, Phase 4 (context and clarifying questions)

No new dependencies.

- `frontend/context.js` (new, pure): the reference rules that were inline in `app.js` (that again, this album, this playlist, uska, the options on screen) plus the new ones. `app.js` only carries out the plan it returns.
- Replies to Iris's questions: after "Which Arijit song do you mean?", a bare "Kesariya" is searched as "kesariya arijit"; after "Which artist do you mean?", the reply plays as an artist. A real command always wins, and the question expires after one reply or 30 s.
- "More songs by that artist", "wahi artist ka ek aur gaana", "isi singer ke aur gaane" play the current artist; with nothing playing, Iris asks which artist.
- "The one you suggested" picks the named option ("uska second version"), plays the only option, or asks which when several are on screen (it used to pick the first silently).
- Opposite wishes ("sad happy songs", "upbeat but slow") get a question instead of keeping the first word. Real combinations like "sad romantic" are left alone.
- Vague requests keep what was said: "Which Arijit song from Aashiqui 2?".
- From the real-account run: "previous" (voice, dock button or ← key) right after Iris played a new song now goes back to the song before it. Spotify's own previous can't leave the new song's album, so Kesariya was unreachable after "play Response". Iris keeps a 10-song history. Once you move within the new album, previous is Spotify's own again.
- `test/context.test.js`: 22/24 dataset context + clarify rows resolve correctly against fixtures (exit bar 85%), plus multi-turn dialogs; 7 new smoke checks (171/171). Held-out parser 58/67 (+1, IRIS-218, an intended Phase 4 goal; see `evaluation/README.md`).

## Unreleased — AI integration, Phase 3 (verified playback, shuffle, repeat)

No new dependencies, no new scopes (`user-modify-playback-state` already covers shuffle/repeat).

- Shuffle on/off and repeat track/context/off now run, via `/me/player/shuffle` and `/me/player/repeat` scoped to the Iris player's `device_id` (the SDK has no methods for them).
- `frontend/verify.js` (new): after every control, Iris reads the SDK's own state (`getCurrentState`, `getVolume`) until it matches what was asked (paused, track changed, volume level, shuffle, `repeat_mode`, track or context playing). The debug log says `Verified:` or `Unverified:` for every action.
- `SpotifyController.control(kind, arg)`: pause, resume, restart, volume, shuffle and repeat retry once if unconfirmed; next and previous never retry, so a slow state update can't skip twice. If still unconfirmed, Iris tells the user instead of staying silent.
- Plays (track and artist/album/playlist) are confirmed the same way after the request is accepted.
- From the real-account run: "repeat this playlist" / "repeat this album" now set repeat-all, and "repeat of" (Chrome's spelling of "repeat off") turns repeat off; both had become song searches.
- `test/verify.test.js` (fake state stream) and a Phase 3 smoke block (13 checks, including a "stuck" player); `docs/MANUAL_CHECKS.md` has a 9-row real-account matrix.

## Unreleased — AI integration, Phase 2 (execute structured intents)

No new dependencies.

- `POST /api/collection` (`backend/music/collections.js`): artist, album (title, or "latest by artist") and playlist (the user's own first, then public search) resolve to a context uri with the same play / choose / not-found gate as tracks. `spotifySearch.js` supports `artist|album|playlist` search and `/me/playlists`; the search limit is clamped to 10 (the Feb 2026 Spotify cap).
- Frontend routes on `intent`. Artist, album and playlist requests play as a context (`SpotifyController.playContext`). `restart` seeks to 0 via the SDK. `clarify` shows Iris's question. References use the current SDK state: "play that again", "a song from this album", "uska naya gaana", "yehi wala". They never become song searches; with nothing to refer to, Iris asks.
- Collection tie-break, from the first real-account check (2026-12-20): results with the same name (duplicate artist profiles, repeated playlists, deluxe and standard editions) collapse to one, keeping Spotify's most relevant, so Iris plays instead of asking. Covers, tributes, lullaby renditions and mashups score half unless the request names them. "÷", "×", "+" and "=" album titles match their spoken words ("Divide"). When an artist is named, it now weighs 60% of an album match. Different names ("Shreya Ghoshal" / "Shreya Jain") still ask.
- Spoken-phrase check fixes (2026-12-20, from Chrome en-IN transcripts): "jara", "fir", "yah", "chalo", "nahin" and "dubara" count as "zara", "phir", "ye", "chalao", "nahi" and "dobara" when detecting commands (never in song queries), so "pause kar jara", "music fir chalao", "yah gana dobara chalo" and "dusra nahin teesra wala" work. "Are so movie wala gana" and a bare "wala gana" ask which song. In tap-to-talk, a leftover "Iris" heard as "rs" is dropped when what follows is a clear command. Shuffle and repeat say they are coming in Phase 3 instead of "Unrecognized command".
- "More like this" says discovery isn't available yet instead of searching the words (Phase 5).
- New OAuth scope `playlist-read-private`. Users must sign in again once; no Dashboard change.
- Tests: `test/collections.test.js`; 16 new smoke checks with a stand-in Spotify; manual checks for Phases 1–2 in `docs/MANUAL_CHECKS.md` plus a read-only console check (`docs/local-checks/collection-check.js`).
- Not verified against real Spotify here: real search results, `context_uri` playback and `/me/playlists` under the Feb 2026 API.

## Unreleased — AI integration, Phase 1 (rules NLU hardening)

`shared/intent.js` only (plus tests and docs); no new dependencies. Includes the volume fix from PR #2 (merged into this branch).

- Commands inside chatty Hinglish are detected on a spelling-normalised copy with edge fillers and Hindi verb endings removed ("agla gaana chalao", "pause kar zara", "awaaz mute kar do", "option two select karo", "nahi doosra nahi, teesra wala"). Song queries are never rewritten.
- New parsed intents (executed from Phase 3): `SHUFFLE_ON/OFF`, `REPEAT_TRACK/CONTEXT/OFF` (types `shuffle_on` etc.).
- Lyric cues ("which song has the line", "whose chorus", "jisme … aata hai") are checked before verbs and preferences.
- Artist ("some Coldplay", "thoda Lucky Ali", "Arijit ka"), pronoun artist ("uska naya gaana"), "my X playlist", "mujhe X album sunna hai", similar-to-this, replay/context references and clarifying questions for vague requests ("woh movie wala gaana").
- Discovery: negated terms become `exclude`; primary label activity > genre > mood (mood beats the Bollywood umbrella); era/energy/acoustic/instrumental no longer turn titles into discovery ("Old Town Road", "Fast Car").
- Eval (parser capability only): original 200 rows 189/200 intent, 195/200 type (was 118/164); held-out test split 57/67 intent, 62/67 type (was 41/55).

## Unreleased — AI integration, Phase 0 (evaluation foundation)

No runtime code changed (`backend/`, `frontend/`, `shared/` untouched); no new dependencies.

- `evaluation/iris_queries.csv`: the 200-query dataset, cleaned (IRIS-093 column shift repaired; IRIS-134 and IRIS-148 romanised from Devanagari), plus 22 provisional coverage rows (shuffle/repeat, clarifying questions, negative constraints, vision examples), expected-slot columns and a stable stratified dev/test split.
- `npm run eval` (`test/eval/run.js`): parser-only report by intent, language, difficulty, category, source, split, pattern tag and slot; `--check` fails on any row that regressed against `evaluation/baseline.json`.
- Baseline: 118/200 intents and 164/200 types on the original rows; 123/222 and 173/222 with the new rows. Parser capability only, not verified playback.

## v6 — "The Stage" frontend + safer voice

Backend and `shared/` are byte-for-byte unchanged (`git diff --stat v5-baseline -- backend shared` is empty). No new dependencies, fonts, CDNs, service worker or getUserMedia.

### Voice (`voice.js`, `spotify.js`, small `app.js` hooks)
- **B1** "Iris iris" is one wake word, not a request for the song "Iris" ("Iris play Iris" still plays it). A repeat is collapsed only when nothing or a clear command follows, so "Iris, Iris by Goo Goo Dolls" and "Iris, Irish Rover" keep their titles as in v5.
- **B2** Fuzzy wake on the first 1–3 words (edit distance ≤ 1 to "iris"/"irish", plus "ayris", "airis", "i wish", "eye ris"…), with a stoplist (kris, tris, idris…) and, for anything not an exact wake word, a required explicit command. Flag `fuzzyWake`.
- **B3** Every final transcript is logged (misses rate-limited); near-misses show "Almost heard: …" under the eye. Flag `nearMiss`.
- **B4** No forced `stop()` after a bare "Iris" — the pause before the command is no longer clipped. Early close only once words follow the wake word.
- **B5** If the final drops the wake word the interim had ("iris play x" → "i risk play x"), the command is recovered.
- **B6** One `audio-capture` error no longer turns the mic off for good (backoff retries, "No mic" until audio flows again); `InvalidStateError` on restart is retried; a watchdog restarts a recognizer that goes silent for 25 s; 250 ms minimum restart delay. Only a real permission denial keeps the mic off.
- **B8** Tap-to-talk: `VoiceControl.listenNow()` / `cancelListening()`, the **Start listening** button, tapping the eye, or the **L** key.
- **B9** Spotify Web API 401 → fetch a fresh token and retry once (the cached token used to go stale after ~1 h).
- A fuzzy wake that the final transcript rejects closes the listening window; a bare "Iris" still open when its window lapses is discarded; the watchdog waits for the first real session (never fights the permission prompt); during an automatic mic retry the mic button turns the mic on rather than muting it; Space returns to play/pause after the eye is clicked. (Found by an independent review pass; each has a test.)
- Also fixed: "play iris" said as the follow-up after a bare "Iris" was swallowed as a new wake; a bare wake that never finalized re-opened listening after the window had closed.

### The Stage UI (`stage.css`, `stage.js`, `flags.js`, `index.html`)
- Full-viewport stage: the eye sized to the screen, wordmark and mic pill on top, glass dock at the bottom with art, title, transport, volume and progress (calls the same `SpotifyController` functions as voice and keyboard).
- Phase atmosphere (CSS only), progress ring around the eye (`arc`), album-art tint (`tint`), "Did you mean" cards (`didYouMean`), first-run chips (`firstRun`), ambient mode with wake lock (`ambient`), diagnostics drawer (`diagnostics`).
- Every state designed: signed out, server waking, connecting, idle, listening, thinking, speaking, resolving, playing, paused, choose, not found, search failed, muted, blocked, no mic, autoplay blocked, Premium required.
- Contrast: `--dim` 3.4:1 → 5.4:1; minimum text 13 px; visible focus; reduced motion respected.

### Extras
- **B7** Music ducks to 25% while Iris listens and is restored after (never over a volume command). `duck.js`, flag `duck`.
- **B10** Eye draws at ~30 fps when idle/off and not at all while the tab is hidden (verified in headless Chromium). Flag `eyeThrottle`.
- **B11** `/auth/status` retried with backoff and "Waking the server…" instead of a dead screen. Flag `coldStart`.

### Tests
- `test/contract.test.js` (DOM ids, script order, events, APIs, routes), `test/voice.test.js` (real `voice.js` with a fake recognizer and clock), `test/duck.test.js`; all in `npm test`.
- `npm run smoke`: headless Chromium against the real frontend with fake speech, SDK and backend (135 checks). `SCREENS=1 npm run smoke` refreshes `docs/screens/`.

## v4 — Search moved server-side; confidence gate; intent parser

**Causes of wrong songs (v3):** `searchTrack()` in `frontend/spotify.js` always returned `ranked[0]` (no confidence floor, karaoke kept as a last resort); `FILLER_WORDS` deleted real title words anywhere in the phrase ("tu", "tune", "kya", "of", "the", "akon"); the fallback loop shrank queries down to a single word; no `market` param; speech recognition ran as `en-US`; commands required exact strings ("pause the music", "next song" failed; "play next" searched for a song called "next"); a single-URI queue left "next" nowhere to go.

- New `backend/music/`: `text.js` (Hinglish phonetic keys), `query.js` (edge-only carrier stripping, multiple readings, structured queries), `rank.js` (hard junk filter, 0–1 scores, dedup, confidence gate), `spotifySearch.js` (`market=from_token`, cache, 429 retry), `llm.js` (optional), `resolver.js`.
- `POST /api/resolve` returns `play` / `choose` / `not_found`; the browser still plays via the SDK.
- `shared/intent.js`: one intent parser for browser + tests (English + Hinglish, option selection, "wrong song").
- Voice: `en-IN`, 4 alternatives sent as extra readings, wake-word near-misses, first-occurrence split.
- Playback in album context; volume changes are relative to the SDK's real volume; stale searches can't start playback after a newer command.
- Tests rewritten: 29 resolver cases + 41 intent cases against a mock catalog (not live Spotify).

## v3.1 — Search: wrong-version fix ("stronger by kanye west" played the karaoke cut)

**Cause:** the transcript kept the word "by", and karaoke titles like `Stronger (Made Famous By Kanye West)` contain every query word, so they scored 0.88 vs 0.76 for the real track.

- Added junk detection (karaoke, tribute, "made famous by", cover, "originally performed", …): junk sinks below any real result but stays as a last resort; skipped if you ask for it ("stronger karaoke").
- Added "title by artist" parsing (last "by"), matched against artist names; the un-split reading is kept so "stand by me" still works.
- Structured Spotify query (`track:"…" artist:"…"`) is tried first; the old fallbacks remain.
- Popularity is a tie-breaker only and optional (Spotify Development Mode may not return it).
- Debug log now tags junk and popularity per candidate.
- `test/matching.test.js` now loads the real code from `spotify.js` (previously a copy that could drift); 13 cases incl. regressions.

## v3 — Polish pass (cosmetic / UX only)

No change to search/matching, SDK init, device activation, auth/refresh, or command parsing.

### Added
- **Album art** (largest image from `player_state_changed`), placeholder + `onerror` fallback. (`polish.js`, `index.html`, `polish.css`)
- **Icons** on Connect / mic / debug buttons via CSS masks — text labels kept, survive `textContent` updates.
- **Toasts** driven by existing `AkonDebug.log` lines ("Song not found", "Volume 85%", errors). Status fields untouched.
- **Listening pulse** (CSS-only, no mic/audio access) and **wake-word flash** (`akon:wake` event from `voice.js`).
- **Optional wake chime** (OscillatorNode, ~130 ms, try/catch) — shipped **OFF** (`CONFIG.chime`).
- **Command history strip** (last 5), `#lastCommand` unchanged.
- **Low-confidence hint** ("Best guess: X — say 'Akon next' if that's wrong") from the already-computed score (`akon:match`, threshold 0.5, UI only).
- **Searching skeleton card** shown when a "play X" command is heard; swapped for real art on resolve (10 s safety timeout).
- **Equalizer bars**, **fade-in of the app view**, distinct **idle / listening / playing** visual states.
- **Mobile layout pass**, **PWA manifest + icons** (no service worker), `aria-live="polite"` on the status card.
- **Keyboard fallback**: Space = pause/resume, ←/→ = previous/next, calling the same `SpotifyController` functions as voice.

### Hooks added to existing files (each 1 guarded line, try/catch, no logic change)
- `voice.js`: fires `akon:wake` (wake word confirmed) and `akon:heard` (parsed command).
- `app.js`: fires `akon:state` inside the existing state callback.
- `spotify.js`: fires `akon:match` with the already-computed top score after the existing log.

### Fixed during this pass
- New `.btn`/`.skeleton`/`.art img` display rules out-specified `.hidden`, which would have kept the login button visible after login; `.hidden { display:none !important }` added in `polish.css`.
- Mouse/touch clicks on the mic button now release focus so Space/arrow shortcuts work (keyboard-triggered clicks keep focus).

## v2 — Post-audit fixes (this patch)

### Fixed
- **Device not showing / race condition**: `window.onSpotifyWebPlaybackSDKReady` is now defined
  immediately at script-load time instead of inside `init()`, so it's never missed regardless of
  when the SDK finishes loading relative to app startup. (`frontend/spotify.js`)
- **"Akon next" reliability**: `nextTrack()` (and `previousTrack()`, `pause()`, `resume()`,
  `setVolume()`) now call the SDK player's own methods directly, which act on this exact browser
  device without depending on Spotify Connect's "active device" state. Web API calls remain as a
  fallback only. (`frontend/spotify.js`)
- **Wrong song selected on noisy/transliterated input**: search now strips filler words (English
  and common Hinglish transliteration tokens), tries progressively shorter query fallbacks, and
  scores every candidate with token-overlap + Levenshtein similarity plus an artist-name boost,
  instead of blindly taking Spotify's raw top-1 result. (`frontend/spotify.js`)
- **Device-not-active errors**: added `transferPlaybackHere()` (explicit `PUT /v1/me/player`
  transfer with exponential backoff, max 3 tries) called automatically on `ready`, and
  `ensureActiveDevice()` called before every playback action. (`frontend/spotify.js`)

### Added
- `GET /auth/debug` — auth/device diagnostics (token expiry, last refresh time, last known device
  id, configured redirect URI). Never exposes tokens or secrets. (`backend/auth.js`)
- `POST /auth/device` — frontend reports its current SDK device id for the debug panel.
  (`backend/auth.js`)
- Hidden, toggleable debug panel in the UI showing the above plus a rolling client-side log of
  commands, search matches/scores, and playback errors. (`frontend/index.html`, `frontend/app.js`,
  `frontend/spotify.js`, `frontend/style.css`)
- `test/matching.test.js` — credential-free unit tests for the search-matching pipeline.
- Server startup now logs the configured redirect URI (not secrets) to make Render/local
  misconfiguration obvious immediately. (`backend/server.js`)

### Changed
- `apiRequest()` now checks `res.ok`, logs failures with status + body, and retries once on
  `429`/`5xx`. (`frontend/spotify.js`)
- `voice.js` strips trailing punctuation from recognized commands before matching.
- `README.md` and `.env.example` updated with a full QA checklist and Render deployment steps.

### Unchanged (by design)
- No UI redesign — the existing layout, styling, and folder structure are preserved; the debug
  panel is additive and hidden by default.
- Still uses the Web Playback SDK exclusively for in-browser playback; the Web API is used only for
  search, transfer, and playback control as before.
- Token storage remains in-memory / single-user, matching the original project's scope.

## v1 — Initial build

- Initial Akon project: Express backend with Spotify OAuth, Web Playback SDK frontend, Web Speech
  API wake-word ("Akon") listener, basic play/pause/next/previous/volume commands.
