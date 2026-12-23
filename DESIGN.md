# Iris v7 — "Wide awake"

The page is an eye. A 3D eyeball looks out through it, takes its colours from the album cover,
and shows what Iris is doing by how it behaves. Next to it is one column with one small line and
one very big line: the song name, your own words while you speak, or what Iris needs from you.

## Files

| File | Role |
|---|---|
| `frontend/eye.js` | The 3D eye: one WebGL2 shader, no library. Lids, gaze, pupil, blink. `window.IrisEye`. |
| `frontend/palette.js` | Album cover pixels -> page and iris colours (OKLCH). Pure, tested in `test/palette.test.js`. |
| `frontend/stage.js` | Which words are big, how they fit, player buttons, options, notes, full screen, log out. |
| `frontend/stage.css` | The only stylesheet. (`style.css` and `polish.css` are gone; what was still used moved here.) |
| `frontend/iris.js` | Captions, `body.phase-*`, and the 2D eye used when the 3D one can't run. |
| `frontend/polish.js` | Toasts, recent commands, hint text, keyboard. Unchanged. |
| `frontend/fonts/` | Anek Latin (variable width and weight), SIL Open Font License, served by us. |
| `frontend/icon.svg`, `icon-192.png`, `icon-512.png` | "Sound iris": an iris made of sound bars. The SVG has fewer, thicker bars so it reads at tab size. |

Script order: `flags.js`, `analytics.js`, Spotify SDK, `intent.js`, `verify.js`, `context.js`, `spotify.js`,
`voice.js`, `voicelevel.js`, `duck.js`, `app.js`, `polish.js`, `palette.js`, `eye.js`, `stage.js`, `iris.js`.
`stage.js` must come before `iris.js`: it decides whether the 2D eye is needed.

## What the eye means

| The eye | Means |
|---|---|
| Blinks, opens in new colours that spread over the page | A new song |
| Wide open, big pupil, ring of light, looks at you | Listening |
| Small pupil, light sweeping round | Thinking |
| Looks at each option in turn | Which one did you mean? |
| Half shut | Paused |
| Shut | Microphone off, blocked or missing |
| Glances left or right | Previous or next |

The reflection in the eye is a window whose five panes are sound bars, like the icon.
Every song gets its own iris pattern, and the same song always gets the same one.
Nothing moves "to the beat": Spotify gives no audio data to apps like this one.

## Words

`#phaseCaption`, `#heardText` and `#dockTitle` hold the words for screen readers and are visually
hidden. `headline()` in `stage.js` picks what people see (`#said`, `#big`, `#suffix`):

| When | Small line | Big line |
|---|---|---|
| Signed out | | Connect Spotify to begin |
| Nothing played yet | | Say "Iris" |
| Listening / thinking | Listening / Thinking | your words |
| Song just found | You said "..." | song name |
| Song playing | Say "Iris" | song name |
| Choosing | You said "..." | Which one? |
| Not found, a question | You said "..." | what Iris answers |

`fit()` tries five letter widths and keeps the best one: short names stretch wide, long names get
narrow and use more lines. Above 26 letters the eye also gets smaller and moves aside. "(From ...)",
"- Live" and similar go on the smaller third line.

## Colours

`--bg`, `--ink`, `--accent` come from the cover. Lightness is fixed, so text stays at 11:1 or better and
buttons at 7.8:1 or better on the covers tested. Black and white covers give a silver eye. With no
cover, or if its pixels can't be read, the page is slate.

## Spotify's rules

Covers are never cropped, covered, tinted, dimmed or animated. Spotify's own logo sits by the player and
links to the song on Spotify.

## When things are limited

- No WebGL2, a software-only graphics card, or the card is lost: the 2D eye (`iris.js`) takes over, same page.
- Slow graphics card: the eye is drawn at a lower resolution (down to half) instead of dropping frames.
- About 30 frames a second at rest; nothing is drawn while the tab is hidden.
- `prefers-reduced-motion`: no blink, no colour wave, no moving words, no idle eye movement.

## Events

Names and payloads are unchanged: `akon:phase`, `akon:wake`, `akon:hearing`, `akon:heard`, `akon:state`,
`akon:match`, `akon:resolved`, `akon:autoplay-blocked`, `iris:listen`, `iris:select {index}`,
`iris:near-miss {text}`, `iris:server {state}`, `iris:login-failed`.

`SpotifyController.seek(ms)` is new (progress bar). Shuffle uses the existing `control('shuffle', on)`, so the
button only lights up when Spotify's own state says so. Log out uses the existing `POST /auth/logout`.

## Flags (`frontend/flags.js`)

| Flag | Default | Turns off |
|---|---|---|
| `fuzzyWake` | `true` | Fuzzy wake matching (exact wake words still work) |
| `nearMiss` | `true` | The "Almost heard" line (misses are still logged) |
| `duck` | `true` | Lowering music while listening |
| `earlyDuck` | `true` | Lowering it as soon as a voice is heard |
| `coldStart` | `true` | `/auth/status` retries + "Waking the server" |
| `eye3d` | `true` | The 3D eye (the 2D one is used) |
| `tint` | `true` | Colours from the cover (the page stays slate) |
| `didYouMean` | `true` | Tappable options (voice "option two" still works) |
| `firstRun` | `true` | First-visit steps |
| `ambient` | `true` | Full-screen eye button |
| `diagnostics` | `true` | The help and diagnostics drawer |
| `eyeThrottle` | `true` | 30 fps at rest |

`arc` (progress ring) is gone: the progress bar can be dragged now.

Per-browser override without editing code:
`localStorage.setItem('iris.flags', JSON.stringify({ eye3d: false }))`, then reload.
