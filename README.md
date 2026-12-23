# Iris v7 — Voice-Controlled AI Music Assistant

![Iris logo](frontend/icon.svg)

### Your music. Your voice. Your Iris.

A browser-based, voice-first music assistant for discovering music and controlling Spotify through natural-language commands.

**Wake-word interaction · English and Hinglish · Intent recognition · Song matching · Spotify Web Playback SDK**

---

## Overview

**Iris** is a browser-based music assistant designed to make music discovery and playback feel more natural. Instead of navigating menus or typing every search, users can speak requests such as:

> "Iris, play Believer by Imagine Dragons."

Iris listens for its wake word, recognises the spoken command, interprets the user's intent and—where the relevant execution path is supported—uses Spotify search and playback to fulfil the request.

The product began with a simple idea: **make existing speakers smarter through software, without requiring dedicated smart-speaker hardware.**

Iris v7 combines browser speech recognition, a shared English/Hinglish intent parser, server-side music resolution and Spotify playback. Its parser can classify a broader range of music requests than the currently verified end-to-end execution paths. This README distinguishes those layers rather than implying that every recognised intent is already a complete feature.

## Product experience

![Iris application interface](docs/screens/iris-stage.png)

*The Stage — Iris's immersive, voice-first interface.*

### Core capabilities

| Capability | What it does |
|---|---|
| Wake word | Activates listening when the user says "Iris". |
| Hands-free listening | Keeps voice interaction available and includes microphone recovery behaviour. |
| Tap-to-talk | Starts a listening window through the interface or the `L` shortcut. |
| English and Hinglish commands | Normalises common English and Hinglish phrasing. |
| Song discovery | Parses song and artist requests, including imperfect or phonetic input. |
| Candidate matching | Ranks Spotify search candidates and uses confidence decisions to avoid blindly choosing weak matches. |
| Alternative selection | Supports presenting and selecting alternatives when a request is ambiguous. |
| Spotify playback | Uses the Spotify Web Playback SDK to play music in the browser. |
| Playback controls | Pause, resume, restart, next, previous, mute, volume, shuffle and repeat, each checked against the player's own state. |
| Artists, albums, playlists | Plays them as a Spotify context, including your own private playlists. |
| Mood, genre and activity | Builds a queue of up to 20 songs for requests such as "upbeat Punjabi songs for the gym". |
| Context and questions | Understands "that artist", "this album" and "option two", and asks when a request is unclear. |
| Lyric lines | Finds a song from a remembered line, checked against its real lyrics. |
| Music ducking | Temporarily lowers playback volume while Iris listens and restores it when appropriate. |
| Diagnostics | Exposes application, voice, authentication and playback diagnostics. |
| Product analytics | Integrates PostHog event tracking for product behaviour. |

### Intent recognition: parser versus execution

`shared/intent.js` turns speech into a structured intent. Recognising a request is not the same as carrying it out correctly, so the two are tracked separately.

| Area | Checked on a real Premium account |
|---|---|
| Songs, artists, albums, playlists, references ("that again") | Yes (2026-12-20) |
| Pause, resume, next, previous, volume, shuffle, repeat | Yes (2026-12-20) |
| Follow-up answers and clarifying questions | Yes (2026-12-20) |
| Mood, genre, language and activity discovery | Some requests tried; the 12-request rating sheet is not filled in |
| Lyric lines (LRCLIB, with optional Gemini) | Some lines tried; not the full table |

Parser accuracy on the evaluation set is in `evaluation/README.md`. Those numbers measure parsing only.

## Example voice commands

Examples of the language Iris understands. See the table above for what has been checked with real playback.

### Song requests

```text
"Iris, play Believer"
"Play Stronger by Kanye West"
"Play Tum Hi Ho"
"Kesariya wala gaana bajao"
"Play Lonely by Akon"
```

### Playback and volume controls

| Command | Intended action |
|---|---|
| "Pause the music" | Pause playback |
| "Resume" | Resume playback |
| "Next song" | Skip to the next track |
| "Previous song" | Return to the previous track |
| "Volume up" | Increase volume |
| "Volume down" | Decrease volume |
| "Set volume to 40" | Set volume to 40% |
| "Mute" | Mute playback |
| "Option two" | Select the second suggested result |

### Discovery requests

```text
"Play something romantic"
"Play some hip-hop"
"Play Hindi romantic songs"
"Play something for the gym"
"Play 2000s Bollywood songs"
"Play some chill R&B"
"Play something slower"
```

### Artist, album and playlist requests

```text
"Play songs by Arijit Singh"
"Play the latest album by The Weeknd"
"Play a playlist for studying"
```

### Lyrics and Hinglish examples

```text
"Play that song that goes I got the power"
"Woh konsa gaana tha tum paas aaye"
"Koi romantic gaana chalao"
"Thoda chill music lagao"
"Agla gaana play karo"
"Awaaz badhao"
```

### Conversational refinement examples

Iris remembers the current song, artist, album, options on screen and last discovery request.

```text
"Play something romantic"
"Something more upbeat"
"Play another one"
"Something in Hindi"
```

## How Iris works

```mermaid
flowchart TD
    A["User speaks"] --> B["Wake-word / listening flow"]
    B --> C["Browser speech recognition"]
    C --> D["Shared intent parser"]
    D --> E{"Command category"}
    E -->|Track request| F["Music query resolution"]
    E -->|Playback control| G["Playback command handler"]
    E -->|Artist / album / playlist| H["Collection lookup"]
    E -->|Mood / genre / activity| Q["Discovery queue"]
    E -->|Unclear request| R["Clarifying question"]
    F --> I["Spotify search"]
    I --> J["Candidate ranking and confidence decision"]
    J --> K{"Resolution"}
    K -->|Confident match| L["Spotify playback"]
    K -->|Ambiguous| M["Offer alternatives"]
    K -->|No match| N["Not found"]
    G --> L
    H --> L
    Q --> L
    D --> P["Product analytics"]
    J --> P
    L --> P
```

### Intent parser design

`shared/intent.js` is shared by browser and Node.js code. It normalises a spoken command and returns a structured result that can include:

- A backward-compatible command `type`
- A structured `intent` category
- A confidence value
- Extracted entities
- Extracted music preferences
- References to conversational context, where applicable
- Intent-specific fields such as a search query, volume value or option index

The parser includes English/Hinglish normalisation, command and control recognition, preference lexicons, and rules for distinguishing explicit playback commands from other phrases. Existing consumers may continue to use the legacy `type` field while newer code can inspect the structured `intent`.

### Song-resolution pipeline

For track requests, the music-resolution layer uses query parsing, Spotify search, candidate scoring and confidence decisions. The goal is to avoid playing the first result without considering whether it matches the requested title and artist.

For a remembered lyric line, the top search results are checked against their lyrics on LRCLIB, and only a song whose lyrics contain the words is played. An optional LLM (Gemini or Anthropic) can suggest candidates for lines that are not in the title; its suggestions must pass the same check. Everything else works without it.

## Technology stack

| Layer | Technologies |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Speech recognition | Browser Web Speech API |
| Backend | Node.js, Express |
| Music catalogue | Spotify Web API |
| Audio playback | Spotify Web Playback SDK |
| Authentication | Spotify OAuth 2.0 |
| Intent recognition | Shared JavaScript parser (`shared/intent.js`) |
| Song resolution | Query parsing, candidate ranking and confidence scoring |
| Lyrics check | LRCLIB (free, no key) |
| Optional AI fallback | Gemini or Anthropic API |
| Product analytics | PostHog |
| Deployment | Render |
| Testing | Node.js test suites; optional Playwright smoke tests |

## Project structure

```text
Iris-v7/
├── frontend/
│   ├── index.html
│   ├── app.js
│   ├── voice.js
│   ├── spotify.js
│   ├── analytics.js
│   ├── flags.js
│   ├── voicelevel.js
│   ├── duck.js
│   ├── polish.js
│   ├── palette.js
│   ├── eye.js
│   ├── stage.js
│   ├── stage.css
│   ├── iris.js
│   ├── fonts/
│   ├── manifest.json
│   └── icon.svg
├── backend/
│   ├── server.js
│   ├── auth.js
│   ├── routes/
│   │   └── resolve.js
│   └── music/
│       ├── llm.js
│       ├── query.js
│       ├── rank.js
│       ├── resolver.js
│       ├── spotifySearch.js
│       └── text.js
├── shared/
│   └── intent.js
├── test/
│   ├── matching.test.js
│   ├── contract.test.js
│   ├── voice.test.js
│   ├── voicelevel.test.js
│   ├── duck.test.js
│   └── smoke/
├── docs/
│   └── MANUAL_CHECKS.md
├── .env.example
├── .gitignore
├── package.json
├── CHANGELOG.md
├── DESIGN.md
├── TASKS.md
├── CLAUDE.md
└── README.md
```

### Important modules

| Module | Responsibility |
|---|---|
| `frontend/app.js` | Connects voice commands, application state and playback actions. |
| `frontend/voice.js` | Wake-word detection, speech recognition, tap-to-talk and microphone recovery. |
| `frontend/spotify.js` | Initialises the Spotify player and controls playback. |
| `frontend/analytics.js` | Initialises PostHog and captures configured product events. |
| `frontend/stage.js` | Drives the primary Iris interface and interaction states. |
| `frontend/voicelevel.js` | Notices a voice over the music, so it can be lowered early. |
| `frontend/duck.js` | Handles volume reduction and restoration while listening. |
| `frontend/flags.js` | Controls optional frontend features. |
| `frontend/context.js` | Resolves references and answers to Iris's questions. |
| `frontend/verify.js` | Confirms from player state that an action happened. |
| `frontend/eye.js` | Draws the 3D eye (WebGL2). |
| `frontend/palette.js` | Takes the page and eye colours from the album cover. |
| `frontend/iris.js` | Captions, and the 2D eye used when the 3D one can't run. |
| `backend/server.js` | Express server, static frontend hosting and API routes. |
| `backend/auth.js` | Spotify OAuth, token handling and authentication diagnostics. |
| `backend/music/query.js` | Parses and normalises music search queries. |
| `backend/music/rank.js` | Scores and ranks candidate tracks. |
| `backend/music/resolver.js` | Coordinates search, ranking and confidence decisions. |
| `backend/music/collections.js` | Artist, album and playlist lookup. |
| `backend/music/discovery.js` | Builds discovery queues, using `discovery-seeds.json`. |
| `backend/music/lyrics.js` | Extracts lyric lines and checks them against LRCLIB. |
| `backend/music/llm.js` | Optional AI-assisted candidate generation. |
| `shared/intent.js` | Shared English/Hinglish command interpretation and structured intent output. |

## Getting started

### Requirements

- Node.js (use a currently supported LTS release).
- npm.
- A Spotify account with Premium for Spotify Web Playback SDK streaming.
- A Spotify Developer application.
- Google Chrome or Microsoft Edge.
- A working microphone and network connection.

### 1. Clone the repository

```bash
git clone https://github.com/snorelax08/Iris-v7.git
cd Iris-v7
```

### 2. Install dependencies

```bash
npm install
```

### 3. Create a Spotify Developer application

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Create an application.
3. Copy its Client ID and Client Secret.
4. Add the local redirect URI used by your environment configuration.

For the default local setup documented in the project:

```text
http://127.0.0.1:8888/auth/callback
```

The redirect URI in the Spotify Developer Dashboard must exactly match `SPOTIFY_REDIRECT_URI`.

### 4. Configure environment variables

Create a local `.env` file from `.env.example`.

macOS/Linux:

```bash
cp .env.example .env
```

Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Set the Spotify credentials and other required values according to `.env.example`. The local callback and port commonly use:

```env
SPOTIFY_CLIENT_ID=your_spotify_client_id
SPOTIFY_CLIENT_SECRET=your_spotify_client_secret
SPOTIFY_REDIRECT_URI=http://127.0.0.1:8888/auth/callback
PORT=8888
```

The current authentication implementation may also require a valid `TOKEN_ENCRYPTION_KEY`. Check `.env.example` and `backend/auth.js` for the exact format and required settings. Do not reuse or replace a production encryption key for local testing.

Optional LLM fallback (off by default; with the default `IRIS_LLM_FOR=lyrics` it is only asked about lyric lines):

```env
IRIS_LLM_PROVIDER=gemini          # none (default) | gemini | anthropic
GEMINI_API_KEY=your_key           # free key from Google AI Studio; never commit it
IRIS_LLM_MODEL=gemini-3.5-flash-lite
IRIS_LLM_TIMEOUT_MS=2500
IRIS_LLM_DAILY_MAX=200            # calls per day, keeps it inside the free tier
IRIS_LLM_FALLBACK_MODEL=          # optional second model when the main one is busy (adds wait)
IRIS_LLM_FOR=lyrics               # lyrics (default): only "the song that goes ..."; all: also missed commands
IRIS_LLM_LYRIC_TIMEOUT_MS=9000    # a lyric search may wait longer than a command
```

Only the spoken request text is sent. On Gemini's free tier Google may use that text to improve its products. A Google AI Pro / Gemini app subscription does not include API access. Measure it before switching it on: `npm run eval:llm` (needs the key; see `docs/MANUAL_CHECKS.md`). An `ANTHROPIC_API_KEY` on its own still selects the Anthropic provider, as before.

Optional lyrics check (Phase 6, free, no key; on by default):

```env
IRIS_LYRICS=off            # skip the LRCLIB lyrics check
IRIS_LYRICS_TIMEOUT_MS=3500
```

Optional Spotify search configuration:

```env
AKON_SEARCH_LIMIT=10
```

**Never commit `.env` files, Spotify secrets, encryption keys or private API credentials.**

### 5. Start Iris

```bash
npm start
```

The documented default local port is `8888`. Open:

```text
http://127.0.0.1:8888
```

If your `.env` or server configuration uses a different port, use the URL printed or configured by your local application.

### 6. Connect Spotify and start listening

1. Select **Connect Spotify**.
2. Sign in and approve the requested permissions. If you signed in before playlist support was added, sign out and in once.
3. Wait for the Spotify Web Playback SDK player to initialise.
4. Allow microphone access in the browser.
5. Say "Iris, play Believer" or use tap-to-talk.

## Product analytics — PostHog

Iris integrates with [PostHog](https://posthog.com/) to understand product usage and identify friction in the voice and playback experience.

The existing README describes a client-side PostHog SDK configuration with automatic page-view tracking, autocapture, page-leave capture and session recording disabled. Verify the current `frontend/analytics.js` configuration before changing analytics behaviour.

Events documented by the project include:

- `app_opened`
- `spotify_auth_succeeded`
- `spotify_auth_failed`
- `player_ready`
- `voice_session_started`
- `voice_session_ended`
- `voice_command_received`
- `intent_parsed`
- `song_search_completed`
- `song_option_selected`
- `playback_attempted`
- `playback_started`
- `playback_failed`
- `command_action_completed`

The PostHog project key used in browser code is a client-side ingestion key, not a private administrative API key. Never expose private PostHog credentials in frontend code.

Review the current analytics implementation and user-consent experience before using analytics with external users.

## Testing

The automated tests need no Spotify account, API key or network.

Run the complete suite:

```bash
npm test
```

The test script currently runs:

1. `node test/matching.test.js` — song matching and resolution behaviour.
2. `node test/contract.test.js` — frontend DOM, scripts, APIs and route contracts.
3. `node test/voice.test.js` — wake-word detection and microphone lifecycle behaviour.
4. `node test/duck.test.js` — volume ducking and restoration behaviour.
5. `node test/collections.test.js` — artist / album / playlist lookup (`POST /api/collection`) against a mock catalog.
6. `node test/verify.test.js` — Phase 3 "done only when the player state matches" rules against a fake state stream.
7. `node test/context.test.js` — Phase 4 references ("that", "uska", "the one you suggested") and replies to Iris's questions, against fixed session states.
8. `node test/discovery.test.js` — Phase 5 discovery: every dataset discovery row's plan honours its slots and exclusions; the queue stays varied on a mock catalog.
9. `node test/lyrics.test.js` — lyric lines are extracted and checked (mocked LRCLIB and Spotify).
10. `node test/llm.test.js` — the optional LLM step (mocked provider).

Run an individual suite with:

```bash
node test/matching.test.js
node test/contract.test.js
node test/voice.test.js
node test/voicelevel.test.js
node test/duck.test.js
node test/collections.test.js
node test/verify.test.js
node test/context.test.js
node test/discovery.test.js
node test/lyrics.test.js
node test/llm.test.js
```

They use stand-ins for Spotify, LRCLIB and the LLM, so also run the checks in `docs/MANUAL_CHECKS.md` with a real account.

### Manual testing

- Connect Spotify and verify the player reaches its ready state.
- Allow microphone access.
- Test wake-word detection and tap-to-talk.
- Play a known English-language track.
- Play a Hindi or Hinglish track.
- Test imperfect song titles and artist names.
- Test ambiguous search results and alternative selection.
- Test pause, resume, next and previous.
- Test volume controls and mute.
- Test microphone recovery after interruptions.
- Verify analytics events in PostHog, subject to the project's consent configuration.
- Test discovery and conversational requests individually; record parser recognition separately from successful playback.

### Optional browser smoke tests

```bash
npm run smoke
```

The smoke test uses Playwright when available. Check `package.json` and the smoke-test documentation for its setup requirements.

### Dataset evaluation

```bash
npm run eval
```

Scores the intent parser against `evaluation/iris_queries.csv` (parser capability only, no Spotify calls). See `evaluation/README.md` for the dataset, the dev/test split and the `--check` regression gate.

## Deployment — Render

Iris uses an Express backend that also serves the frontend. The project has been deployed as a Render Web Service.

Typical Render settings:

| Setting | Value |
|---|---|
| Runtime | Node |
| Build command | `npm install` |
| Start command | `npm start` |
| Branch | `main` |

Configure the Spotify credentials and all other required environment variables in the Render service's environment settings. Do not commit production secrets.

The production Spotify callback must match the URL configured in both Render and the Spotify Developer Dashboard:

```text
https://YOUR-SERVICE.onrender.com/auth/callback
```

After deployment, verify application loading, Spotify OAuth, player initialisation, microphone permissions, song resolution, playback controls and analytics delivery. A successful GitHub merge does not by itself prove that a deployment completed successfully.

## Security and production considerations

Iris handles Spotify credentials and user-authorised playback. Authentication and token handling must be reviewed against the current implementation before the service is exposed to additional users.

Important areas to verify include:

- OAuth state generation and validation.
- Session isolation between browsers and users.
- Secure session-cookie settings.
- Token encryption and encryption-key management.
- Access-token expiry and refresh behaviour.
- Persistent session storage and database configuration.
- Logout and token revocation behaviour.
- Rate limiting and safe error handling.
- Avoiding secrets and sensitive tokens in logs.
- Analytics consent and data-retention practices.

Do not assume that a local test or passing unit tests establish production security or multi-user readiness. Keep production credentials in the hosting provider's secret environment configuration, never in source control.

## Current limitations

- Spotify Web Playback SDK streaming requires Spotify Premium.
- Playback takes place through the browser's Spotify Web Playback SDK device.
- Browser speech recognition support varies by browser and operating system.
- Microphone permission is required for voice interaction.
- The browser/device must remain active for continuous voice interaction.
- Compound sentences ("skip this one and keep the playlist going") are not reliably understood.
- Discovery uses playlists, a hand-made artist list and keyword search, because Spotify's recommendation endpoints are not available to this app.
- A lyric line that is not in the song title needs the optional LLM.
- Live Spotify behaviour and authentication should be tested separately from automated unit tests.

## Roadmap

Potential areas for future development include:

- More robust multi-user authentication and session management.
- Better multilingual and Indian-accent speech handling.
- More reliable wake-word activation across devices.
- Shuffle and logout buttons, and seeking from the progress bar.
- Better discovery quality and user preferences.
- Understanding compound commands.
- Stronger product analytics, retention measurement and user consent controls.
- Exploring a companion agent skill for AI coding agents and agent marketplaces.

An agent-skill distribution is an exploratory possibility, not a current Iris integration. The primary product remains the browser-based voice music assistant.

## Contributing

Iris is an evolving project. Contributions should be focused, tested and consistent with the existing architecture.

```bash
git clone https://github.com/snorelax08/Iris-v7.git
cd Iris-v7
npm install
npm test
```

Please preserve existing test coverage, document behavioural changes and never commit credentials or local environment files.

## License

Iris's code is released under the [MIT License](LICENSE). It does not cover the Spotify name and logo (`frontend/spotify-logo.png`), which belong to Spotify, or the Anek Latin font, which has its own [SIL Open Font License](frontend/fonts/OFL.txt). Music, album covers and lyrics shown by Iris belong to their owners.

## Acknowledgements

- [Spotify Developer Platform](https://developer.spotify.com/documentation/web-api)
- [Spotify Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk)
- [PostHog](https://posthog.com/)
- [LRCLIB](https://lrclib.net/) — lyrics
- [Google Gemini](https://ai.google.dev/) and [Anthropic](https://www.anthropic.com/) — optional AI-assisted song resolution
- [Node.js](https://nodejs.org/)
- [Express](https://expressjs.com/)

---

**Iris — Your music, one conversation away.**

Built with curiosity, music and a lot of iteration.
