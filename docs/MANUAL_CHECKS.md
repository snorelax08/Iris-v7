# Manual checks — real microphone + real Spotify Premium (v6)

The automated tests use a scripted fake recognizer and a fake Spotify SDK. These ten
checks cover what only a real voice, a real mic and a real Premium account can prove.
Use desktop Chrome, music speakers on, normal room noise. Open the Diagnostics drawer
(sliders icon, top right) and press "Show Debug Info" to watch the log while you test.

| # | Do this | Pass when |
|---|---|---|
| 1 | With nothing playing, say "Iris". Wait 2 seconds, then say "play Believer". | The eye opens wide on "Iris", stays listening through the pause (no "Closing the utterance" line in the log before you speak), then Believer plays. |
| 2 | Say "Iris iris". | Listening opens and **no song plays**; the log shows `listening for a command`, not a search for "iris". Then say "play Iris" — The Goo Goo Dolls' Iris plays. |
| 3 | While music plays at a normal level, say "Iris, pause". | The music dips to about a quarter as soon as you say "Iris", then playback pauses; the log shows "Lowered music" then "Restored music". Say "Iris, resume". |
| 4 | Say "Iris, next", then "Iris, volume up". | The track skips; the volume goes up from the level you had before the dip (not from 25%). |
| 5 | Press "Start listening" (or tap the eye, or press L). Say "play Kesariya" with no wake word. | It plays. The button is filled in and says "Listening… (tap to cancel)" when you hover; tapping again cancels. |
| 6 | Press "Mute microphone", say "Iris, pause", then press "Turn on microphone" and say it again. | Nothing happens while muted (pill "Muted"); after unmuting the pause works. |
| 7 | Hide the tab (switch tabs) for a full minute while music plays, come back, say "Iris, next". | Music kept playing at full volume while hidden; the command works on return without a reload. |
| 8 | Say "Iris, play Stronger" (an ambiguous title). | "Which one?" appears with all three options if Iris asks, or a "Not it?" line with the runners-up if it picked one. Tapping one plays that song; saying "Iris, option two" does the same. |
| 9 | Click the full-screen icon. Leave the mouse still for 3 s, then press Esc. | Only the eye and the song name remain, the cursor hides, the screen does not sleep; Esc (or any tap) brings everything back. |
| 10 | Leave the page open for over an hour, then say "Iris, play Believer". | It plays; if the token had expired the log shows "Access token refreshed after 401 — retrying". |

Also worth a glance: unplug or switch the microphone while idle. The pill should show
"No mic" and then "Ready" again within ~30 s of plugging it back in, without a reload.
Deny the microphone in the address bar: the pill shows "Blocked" with Retry, and nothing
retries in a loop.

## AI integration, Phases 1–2 (real mic + real Spotify Premium)

Sign out and back in once first: Phase 2 adds the `playlist-read-private` scope, which takes effect at the next sign-in. No Spotify Dashboard change is needed.

**Step 1: lookup check (no playback).** With Iris open and signed in, paste `docs/local-checks/collection-check.js` into the DevTools console. Every row should read PASS. Rows marked CHECK have no fixed answer: confirm the name looks right.

**Step 2: say these.** Keep the debug log open. The "Pass when" column describes what you should hear and see.

| # | Say | Pass when |
|---|---|---|
| 1 | "Iris, agla gaana chalao" | The track skips. The log shows `NEXT_TRACK`, not a search for "agla gaana". |
| 2 | "Iris, pause kar zara", then "Iris, music phir se chalu karo" | It pauses, then resumes. |
| 3 | "Iris, awaaz thodi tez karo", then "Iris, bhai volume zara kam kar" | The volume goes up, then down. |
| 4 | "Iris, play some Coldplay" | Coldplay songs play, with the artist as the context ("Playing Coldplay"). |
| 5 | "Iris, mujhe After Hours album sunna hai" | The After Hours album plays from its first track. |
| 6 | "Iris, play my *(one of your playlist names)* playlist" | Your own playlist plays. |
| 7 | "Iris, play Believer", then "Iris, ye gaana dobara chalao" | Believer jumps back to 0:00. |
| 8 | "Iris, play that again" | The current song starts again from the top. No search appears in the log. |
| 9 | "Iris, play a song from this album" | The current track's album plays. |
| 10 | "Iris, uska naya gaana chalao" | The current artist plays as the context. |
| 11 | "Iris, woh movie wala gaana chalao" | Iris asks "Which song do you mean?" and nothing plays. |
| 12 | "Iris, play more songs like this" | A queue of similar songs plays (Phase 5, see below). |
| 13 | "Iris, play Stronger", then "Iris, nahi doosra nahi, teesra wala" | Option three plays. |
| 14 | Music at 70% on speakers: listen for two minutes without speaking, then talk to someone without saying "Iris" | The music does not dip by itself; it dips at most three times for the talking |
| 14 | "Iris, shuffle on karo" | Shuffle turns on (Phase 3, see below). The log shows `SHUFFLE_ON`, not a song search. |

## AI integration, Phase 3: verified playback (real Spotify Premium)

Every control now reads the Iris player's own state afterwards. The debug log says `Verified: <action>` when Spotify's state matches, or `Unverified: <action>` and Iris says "the player doesn't show it" when it doesn't. Pass = the action happens AND the log says `Verified`. Open the Spotify app on your phone as a second view to confirm shuffle and repeat.

| # | Say (while a song plays) | Pass when |
|---|---|---|
| 1 | "Iris, play Believer" | Believer plays; log `Verified: playing spotify:track:…`. |
| 2 | "Iris, pause" / "Iris, resume" | Pauses, resumes; `Verified: pause`, `Verified: resume`. |
| 3 | "Iris, next" / "Iris, previous" | Skips once (never twice), goes back; `Verified: next`, `Verified: previous`. |
| 4 | "Iris, volume 40", "Iris, volume up", "Iris, mute", "Iris, unmute" | Each level changes; `Verified: volume` each time. |
| 5 | "Iris, restart" | Back to 0:00; `Verified: restart`. |
| 6 | "Iris, shuffle on karo", then "Iris, stop shuffling" | Shuffle on, then off (phone app agrees); `Verified: shuffle` twice. |
| 7 | "Iris, repeat this song", "Iris, repeat this playlist", "Iris, repeat off" | Repeat one, repeat all, off; `Verified: repeat` three times. |
| 8 | "Iris, play some Coldplay" | Coldplay plays; `Verified: playing spotify:artist:…`. |
| 9 | "Iris, pause" with nothing loaded (fresh page, no song yet) | Iris says the player doesn't show it, instead of pretending. |

## AI integration, Phase 4: context and clarifying questions (real mic + Premium)

| # | Say | Pass when |
|---|---|---|
| 1 | "Iris, play that song by Arijit", then "Iris, Kesariya" | Iris asks "Which Arijit song do you mean?", then Kesariya by Arijit plays. The log shows `Answer to the last question (song): "kesariya arijit"`. |
| 2 | "Iris, play that Arijit song from Aashiqui 2", then "Iris, Tum Hi Ho" | Asks "Which Arijit song from Aashiqui 2?", then Tum Hi Ho plays. |
| 3 | "Iris, play Believer", then "Iris, now play more songs by that artist" | Imagine Dragons plays as the artist context. |
| 4 | "Iris, wahi artist ka ek aur gaana laga do" (while a song plays) | The current artist plays. |
| 5 | Refresh the page, then "Iris, more songs by that artist", then "Iris, Lucky Ali" | Asks "Which artist do you mean?", then Lucky Ali plays. |
| 6 | "Iris, play Stronger" (options show), then "Iris, jo abhi suggest kiya tha, uska second version play karo" | Option two plays. Without "second", Iris asks which option. |
| 7 | "Iris, play sad happy songs" | Iris asks "Do you want it sad or happy?" and nothing plays. |
| 8 | "Iris, play that song by Arijit", then "Iris, pause" | The music pauses; the answer rule never swallows a command. |
| 9 | "Iris, play Kesariya", then "Iris, play Believer", then "Iris, previous song" | Kesariya plays again; the log shows `Back to the song before the last play`. Repeat with the dock's previous button. |

## AI integration, Phase 5: discovery (real mic + Premium, rated by you)

Discovery has no single right answer, so this is a rating, not pass/fail. For each request, listen to the first 5 songs (say "next" to skip through) and score 1–5 on each of:
- **Fits:** does it match what you asked for?
- **Language:** is it in the language you asked for (or implied)?
- **Respected:** were the "not X" / "X ke alawa" parts kept out?

The debug log shows `Discover "<label>" -> play, N songs (playlists: …; seeds: …)` so you can see where the songs came from. Target: an average of 4/5 or better.

| # | Say | Fits | Language | Respected |
|---|---|---|---|---|
| 1 | "Iris, play upbeat Punjabi songs for the gym" | | | n/a |
| 2 | "Iris, koi romantic Hindi song chalao" | | | n/a |
| 3 | "Iris, I'm feeling low. Play something romantic but not too sad" | | | |
| 4 | "Iris, play something energetic, preferably Hindi, but not the usual Bollywood songs" | | | |
| 5 | "Iris, kuch romantic chalao but Arijit ke alawa" | | | |
| 6 | "Iris, play some lo-fi music for study" | | n/a | n/a |
| 7 | "Iris, play 90s Bollywood romantic songs" | | | n/a |
| 8 | "Iris, play something like The Weeknd" | | | n/a |
| 9 | While a song plays: "Iris, play more songs like this" | | | n/a |
| 10 | After #1: "Iris, same vibe, but choose a different singer" | | | |
| 11 | "Iris, shaam ke liye relaxing ghazals chalao" | | | n/a |
| 12 | "Iris, play sad happy songs" | Iris should ask "sad or happy?" and play nothing | | |

## AI integration, Phase 6: lyrics (real mic + Premium)

How it works now: the remembered words are pulled out of the sentence, the normal song search runs on them, and each of its top picks is checked against that song's real lyrics on LRCLIB (free, no key). The top 6 results are checked. A song plays only if it is the one song whose lyrics contain the words. If its covers have the words too, Iris asks which one. A song LRCLIB has no lyrics for is offered as an option, never played. The debug log shows `Lyrics "<words>" -> <song>: has the words | not in lyrics | no lyrics`.

Limit, on purpose: Iris can only find songs whose **title** is close to the line. A line that isn't in the title ("is this the real life" for Bohemian Rhapsody) needs a source that knows lyrics, which is the LLM step next. Those rows should say "I couldn't find a song with those words", never play something wrong.

| # | Say | Expected |
|---|---|---|
| 1 | "Iris, find the song that goes something like tum hi ho, I think it's from Aashiqui 2" | Tum Hi Ho, Arijit Singh |
| 2 | "Iris, woh gaana jisme channa mereya mereya aata hai" | Channa Mereya |
| 3 | "Iris, kaunsa gaana hai jisme tera hone laga hoon aata hai" | Tera Hone Laga Hoon |
| 4 | "Iris, play the song whose chorus says don't stop believin" | Don't Stop Believin', Journey |
| 5 | "Iris, that old song with stand by me, play it" | Stand by Me, Ben E. King |
| 6 | "Iris, play the song with the line we found love in a hopeless place" | We Found Love, Rihanna |
| 7 | "Iris, find the song that says I came in like a wrecking ball" | Wrecking Ball, Miley Cyrus |
| 8 | "Iris, play the song that goes hello darkness my old friend" | Not Adele's "Hello". Without the LLM, "couldn't find" or a cover is possible |
| 9 | "Iris, which song has the line is this the real life" | Nothing wrong plays. Without the LLM, "couldn't find" is fine |

## LLM step: bake-off (your machine, your Gemini key)

1. In `.env`: `IRIS_LLM_PROVIDER=gemini` and `GEMINI_API_KEY=...` (free key from Google AI Studio). Don't paste the key anywhere else.
2. `npm run eval:llm` (about 7 minutes: it waits 4.5 s between calls to stay inside the free tier). Optional: `npm run eval:llm -- --model gemini-3.1-flash-lite` to compare. If Google keeps saying "high demand", the script waits and retries; calls that still fail are shown as SKIP and left out of the numbers. If the summary warns that over 10% failed, run it again later, or add `-- --fallback gemini-3.1-flash-lite`.
3. Paste the "Summary" block back. It has no key or account data.

Pass to switch it on: "real songs turned into commands" is 0, lyric top 3 >= 80%, and the speed is acceptable for a voice command. Control commands the rules already understand never reach the LLM.

Then a spoken check with the server restarted (below).

Bake-off result 2026-12-21 (gemini-3.5-flash-lite): lyrics 16/17 right first guess; commands fixed 4/9 but turned 1 real song into a command, median 5 s. Decision: **lyric lines only** (`IRIS_LLM_FOR=lyrics`, the default). Expect a few seconds' wait on lyric requests.

| # | Say | Expected |
|---|---|---|
| 1 | "Iris, which song has the line is this the real life" | Bohemian Rhapsody, with `has the words` in the Lyrics line |
| 2 | "Iris, play the song that goes hello darkness my old friend" | The Sound of Silence (or a question), never Adele's Hello |
| 3 | "Iris, find the song that says I came in like a wrecking ball" | Wrecking Ball, Miley Cyrus |
| 4 | "Iris, woh gaana jisme channa mereya mereya aata hai" | Channa Mereya |
| 5 | "Iris, play Kesariya" | Plays as before, no wait |
| 6 | "Iris, woh konsa gaana tha tum paas aaye" | Kuch Kuch Hota Hai, played or offered as an option |
| 7 | "Iris, skip this one and keep the playlist going" | Same as before this step (LLM not asked for commands) |

## Small bug pass (2026-12-22, real mic + Premium)

Restart the server and reload the page first.

| # | Do | Expected |
|---|---|---|
| 1 | "Iris, play Kesariya song" | Kesariya plays, not an artist |
| 2 | "Iris, play Arijit Singh song" | Arijit Singh plays |
| 3 | "Iris, play Rap God" / "Iris, play Party in the USA" | That song |
| 4 | "Iris, volume up by 20" / "Iris, volume fifty" | +20 / 50% |
| 5 | Play a song, play another, then next, previous, previous | Ends on the first song |
| 6 | Reload, then "Iris, option two" | Says there is nothing to pick from |
| 7 | Restart the server with the page open, then "Iris, play Believer" | Says you're signed out; reload shows Connect Spotify |

## Wide awake (new design, 2026-12-22)

Needs a real Spotify Premium account, a microphone and a computer with a graphics card. Not run yet.

| # | Do this | Expect |
|---|---|---|
| 1 | Open the page signed in, wait | A 3D eye, moving smoothly, following the pointer. "Say “Iris”" beside it |
| 2 | "Iris, play Believer" | Eye opens wide, your words appear big, then a blink, the page takes the cover's colours, "Believer" is big |
| 3 | Play a song with a very long name | The whole name fits beside the eye |
| 4 | Next, previous (buttons and voice) | A blink per song; skipping quickly ends on the song that is playing |
| 5 | Drag the progress bar and let go | The song continues from there |
| 6 | Shuffle button, then "Iris, shuffle off" | The dot appears, then goes away |
| 7 | "Iris, play Stronger" | "Which one?" with options; voice "option two" and tapping both work |
| 8 | Microphone button | The eye shuts; pressing again opens it |
| 9 | Full-screen button, wait 3 s, then tap | Eye fills the screen with the song name, cursor hides, tap leaves |
| 10 | Log out button | Music stops, "Connect Spotify" shows; signing in again works |
| 11 | The same on a phone | Eye on top, words and controls below, nothing cut off |
| 12 | Leave it playing for 10 minutes, then say "Iris, pause" | Music never stutters, the fan stays reasonable, and Iris still hears you |
| 13 | Music at 70% on speakers, say "Iris, pause" five times, playing again in between | Iris hears at least four. Debug info says "Microphone: echo cancelling on" and few "Recognizer stalled" lines |
| 14 | "Iris, gaana roko", "Iris, gaana chalu karo", "Iris, gaana roko", "Iris, gaana wapas chalu karo" | Pauses, continues the same song, pauses, continues; no song search |

## Wake word (2026-12-23)

Needs Chrome 139+, a microphone, speakers and Spotify Premium. Not run yet.

| # | Do this | Expect |
|---|---|---|
| 1 | Open the ? drawer, "Hearing you over music", Download | "Done." Debug info says "Speech recognition: on this device" |
| 2 | Reload | The same line appears by itself, the Download button is gone |
| 3 | Music at 70% on speakers, "Iris, pause" five times, playing again in between | Pauses at least four times |
| 4 | The same with "Iris, next", "Iris, volume up", "Iris, play Believer" | At least four of five right |
| 5 | "Iris, play Kesariya", "Iris, gaana roko", "Iris, play Tum Hi Ho" | As good as before the download. If Hindi names got worse, note what Debug info heard |
| 6 | Talk normally for five minutes with music on, say "Irish" once | Iris runs no command |
