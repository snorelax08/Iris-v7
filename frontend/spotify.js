/**
 * SpotifyController
 * Handles the Spotify Web Playback SDK (in-browser player device) and
 * the Spotify Web API (playback control only; search lives in the backend).
 *
 * IMPORTANT: This ONLY controls playback on the Web Playback SDK device
 * created in this browser tab. It never touches the Spotify desktop app.
 *
 * Note: this module is named "SpotifyController" (not "Spotify") to avoid
 * clashing with the global `Spotify` object injected by the SDK script.
 *
 * v2 (post-audit) changes:
 *  - Fixed a race condition where window.onSpotifyWebPlaybackSDKReady could
 *    fire before init() was called, silently dropping the ready event.
 *  - Explicitly transfers playback to this browser device on ready, with
 *    retry/backoff, so the device reliably shows up as active.
 *  - pause/resume/next/previous/volume now prefer the SDK player's own
 *    methods (scoped to this exact device) with a Web API fallback, instead
 *    of relying solely on device_id query params against "the active device".
 *  - (v4) Search/matching moved server-side: see backend/music/ and POST /api/resolve.
 */
const SpotifyController = (() => {
  // ---- Shared lightweight debug logger (also used by voice.js / app.js) ----
  window.AkonDebug =
    window.AkonDebug ||
    {
      logs: [],
      log(msg, level = 'info') {
        const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
        this.logs.push(line);
        if (this.logs.length > 60) this.logs.shift();
        const fn = console[level] ? console[level] : console.log;
        fn.call(console, `[Iris] ${msg}`);
        const panel = document.getElementById('debugLog');
        if (panel && !panel.classList.contains('hidden')) {
          panel.textContent = this.logs.join('\n');
        }
      }
    };
  const log = (msg, level) => window.AkonDebug.log(msg, level);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let player = null;
  let deviceId = null;
  let deviceActivated = false;
  let accessToken = null;
  let onStateChangeCallback = null;
  // Phase 4 follow-up: what played, and the first song of Iris's latest play, so
  // "previous" can cross back over a new context (see IrisContext.backTarget).
  let history = [];
  let freshPending = false;
  let freshUri = null;

  // --- Fix: race condition on SDK readiness ---
  // window.onSpotifyWebPlaybackSDKReady is called by the externally-loaded
  // spotify-player.js script ONCE, whenever its internal setup finishes.
  // That can happen before our app code ever calls init() (e.g. while we're
  // still awaiting the /auth/status check). Previously this callback was
  // defined *inside* init(), so if the SDK fired first, the callback was
  // undefined and the whole player silently never initialized — this is
  // the root cause of "Iris Web Player doesn't show up as a device".
  //
  // Fix: define the global callback immediately (at script-parse time,
  // before any async work happens), and use a small flag/queue so it works
  // no matter which of (SDK ready, init() called) happens first.
  let sdkReady = false;
  let pendingInit = null;

  window.onSpotifyWebPlaybackSDKReady = () => {
    sdkReady = true;
    log('Spotify Web Playback SDK loaded');
    if (pendingInit) {
      const { onReady, onStateChange } = pendingInit;
      pendingInit = null;
      createPlayer(onReady, onStateChange);
    }
  };

  async function getToken() {
    const res = await fetch('/auth/token');
    if (!res.ok) throw new Error('not_logged_in');
    const data = await res.json();
    accessToken = data.access_token;
    return accessToken;
  }

  /**
   * Public entry point. Safe to call before or after the SDK script has
   * finished loading — see race-condition fix above.
   */
  function init(onReady, onStateChange) {
    if (sdkReady) {
      createPlayer(onReady, onStateChange);
    } else {
      pendingInit = { onReady, onStateChange };
    }
  }

  async function createPlayer(onReady, onStateChange) {
    onStateChangeCallback = onStateChange;
    try {
      await getToken();
    } catch (err) {
      // Used to stay on "Connecting the Spotify player..." forever. stage.js shows this line.
      log(`SDK auth error: ${err.message}`, 'error');
      return;
    }

    player = new Spotify.Player({
      name: 'Iris Web Player',
      getOAuthToken: (cb) => {
        getToken().then(cb).catch((err) => log(`getOAuthToken failed: ${err.message}`, 'error'));
      },
      volume: 0.7
    });

    player.addListener('ready', ({ device_id }) => {
      deviceId = device_id;
      deviceActivated = false;
      log(`Iris Web Player ready (device ${device_id})`);

      // Report the device id to the backend purely for the /auth/debug panel.
      fetch('/auth/device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id })
      }).catch(() => {});

      // Explicitly transfer playback here so this device is marked ACTIVE,
      // not just "available". Without this, the first play command usually
      // still works (Spotify auto-activates on play), but subsequent
      // pause/next/previous calls can behave inconsistently if some other
      // Spotify Connect device is (or later becomes) the active one.
      transferPlaybackHere();

      if (onReady) onReady(device_id);
    });

    player.addListener('not_ready', ({ device_id }) => {
      deviceActivated = false;
      log(`Iris Web Player went offline (device ${device_id})`, 'warn');
    });

    player.addListener('initialization_error', ({ message }) => log(`SDK init error: ${message}`, 'error'));
    player.addListener('authentication_error', ({ message }) => log(`SDK auth error: ${message}`, 'error'));
    player.addListener('account_error', ({ message }) =>
      log(`SDK account error (Spotify Premium required): ${message}`, 'error')
    );

    // Autoplay blocked (no user gesture yet — the old Start click used to provide one).
    // Surface it so the UI can ask for a single tap instead of failing silently.
    player.addListener('autoplay_failed', () => {
      log('Browser blocked autoplay — tap anywhere on the page to allow sound', 'warn');
      try { window.dispatchEvent(new CustomEvent('akon:autoplay-blocked')); } catch (e) { /* ignore */ }
    });

    player.addListener('player_state_changed', (state) => {
      const t = window.IrisContext && IrisContext.trackFromState(state);
      if (t) {
        const fresh = freshPending && (!history.length || history[history.length - 1].uri !== t.uri);
        if (fresh) {
          freshUri = t.uri;
          freshPending = false;
        }
        history = IrisContext.remember(history, t, fresh);
      }
      if (state && onStateChangeCallback) onStateChangeCallback(state);
    });

    player.connect();
  }

  // ---- Web API request helper with basic error visibility + retry ----
  async function apiRequest(url, options = {}, retriesLeft = 1, authRetried = false) {
    if (!accessToken) await getToken();

    let res;
    try {
      res = await fetch(url, {
        ...options,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });
    } catch (err) {
      log(`Network error calling ${options.method || 'GET'} ${url}: ${err.message}`, 'error');
      throw err;
    }

    if (!res.ok && res.status !== 204) {
      const bodyText = await res.text().catch(() => '');
      log(`${options.method || 'GET'} ${url} -> ${res.status} ${bodyText}`.slice(0, 300), 'warn');

      // B9 (v6): the cached token expires after ~1 h. On 401, fetch a fresh one from the
      // backend (which refreshes it) and retry once, instead of failing until reload.
      if (res.status === 401 && !authRetried) {
        const previous = accessToken;
        try {
          accessToken = null;
          await getToken();
          log('Access token refreshed after 401 — retrying');
          return apiRequest(url, options, retriesLeft, true);
        } catch (err) {
          accessToken = previous; // keep v5 behaviour: hand back the 401 response, don't start throwing
          log(`Token refresh after 401 failed: ${err.message}`, 'warn');
        }
      }

      if ((res.status === 429 || res.status >= 500) && retriesLeft > 0) {
        await sleep(400);
        return apiRequest(url, options, retriesLeft - 1);
      }
    }

    return res;
  }

  // ---- Device activation (fixes "device not showing" / race conditions) ----
  async function transferPlaybackHere(retriesLeft = 3, delay = 400) {
    if (!deviceId) return false;

    try {
      const res = await apiRequest('https://api.spotify.com/v1/me/player', {
        method: 'PUT',
        body: JSON.stringify({ device_ids: [deviceId], play: false })
      });

      if (res.ok || res.status === 204) {
        deviceActivated = true;
        log('Playback transferred to Iris Web Player');
        return true;
      }

      throw new Error(`transfer returned status ${res.status}`);
    } catch (err) {
      log(`Playback transfer attempt failed: ${err.message}`, 'warn');
      if (retriesLeft > 0) {
        await sleep(delay);
        return transferPlaybackHere(retriesLeft - 1, delay * 2);
      }
      log('Giving up on playback transfer after 3 attempts — will still try to play', 'error');
      return false;
    }
  }

  async function ensureActiveDevice() {
    if (!deviceId) {
      log('No Iris Web Player device yet — is the SDK connected?', 'warn');
      return false;
    }
    if (deviceActivated) return true;
    return transferPlaybackHere();
  }

  // Song search/matching moved to the backend (POST /api/resolve, backend/music/*):
  // it needs a confidence gate, caching, an optional LLM step (API key can't live
  // in the browser) and offline tests. This controller now only does playback.

  // ---- Playback control ----
  // contextUri (the track's album): playing a bare `uris: [uri]` queue left
  // nothing after the song, so "Akon next" had nowhere to go and looked broken.
  // With the album as context, next/previous always have somewhere to move.
  async function playTrack(uri, contextUri) {
    await ensureActiveDevice();
    if (!deviceId) {
      log('Cannot play — no active Iris Web Player device', 'error');
      return false;
    }

    freshPending = true;
    const bodyFor = (withContext) =>
      withContext
        ? { context_uri: contextUri, offset: { uri }, position_ms: 0 }
        : { uris: [uri], position_ms: 0 };
    const attemptPlay = (withContext) =>
      apiRequest(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
        method: 'PUT',
        body: JSON.stringify(bodyFor(withContext))
      });
    const good = (r) => r.ok || r.status === 204 || r.status === 202;

    let useContext = !!contextUri;
    let res = await attemptPlay(useContext);
    if (!good(res) && useContext) {
      // Offset can fail for relinked tracks; the bare URI always works.
      log(`Play with album context failed (status ${res.status}) — retrying without context`, 'warn');
      useContext = false;
      res = await attemptPlay(false);
    }
    if (!good(res)) {
      log(`Play failed (status ${res.status}) — retrying once`, 'warn');
      await sleep(500);
      res = await attemptPlay(false);
    }

    const ok = good(res);
    log(ok ? `Playing ${uri}` : `Play failed after retry (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  // Phase 2: play a whole artist / album / playlist (context uri from /api/collection).
  async function playContext(contextUri) {
    await ensureActiveDevice();
    if (!deviceId) {
      log('Cannot play — no active Iris Web Player device', 'error');
      return false;
    }
    freshPending = true;
    const attempt = () =>
      apiRequest(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
        method: 'PUT',
        body: JSON.stringify({ context_uri: contextUri })
      });
    let res = await attempt();
    if (!(res.ok || res.status === 204 || res.status === 202)) {
      log(`Play context failed (status ${res.status}) — retrying once`, 'warn');
      await sleep(500);
      res = await attempt();
    }
    const ok = res.ok || res.status === 204 || res.status === 202;
    log(ok ? `Playing ${contextUri}` : `Play context failed after retry (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  // Phase 5: a discovery queue. A list of uris (no context) so next/previous walk it.
  async function playUris(uris) {
    await ensureActiveDevice();
    if (!deviceId || !uris || !uris.length) return false;
    freshPending = true;
    const attempt = () =>
      apiRequest(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
        method: 'PUT',
        body: JSON.stringify({ uris: uris.slice(0, 50), position_ms: 0 })
      });
    let res = await attempt();
    if (!(res.ok || res.status === 204 || res.status === 202)) {
      log(`Play queue failed (status ${res.status}) — retrying once`, 'warn');
      await sleep(500);
      res = await attempt();
    }
    const ok = res.ok || res.status === 204 || res.status === 202;
    log(ok ? `Playing a queue of ${uris.length} songs` : `Play queue failed after retry (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  // Move to a point in the current song (the progress bar). SDK first: it acts on this exact device.
  async function seek(ms) {
    const position = Math.max(0, Math.round(ms));
    if (player) {
      try {
        await player.seek(position);
        log(`Moved to ${Math.round(position / 1000)} s via SDK`);
        return true;
      } catch (err) {
        log(`SDK seek() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(`https://api.spotify.com/v1/me/player/seek?position_ms=${position}&device_id=${deviceId}`, {
      method: 'PUT'
    });
    return res.ok || res.status === 204;
  }

  // Phase 2: "restart" / "ye gaana dobara".
  const restart = () => seek(0);

  async function pause() {
    if (player) {
      try {
        await player.pause();
        log('Paused via SDK');
        return true;
      } catch (err) {
        log(`SDK pause() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(`https://api.spotify.com/v1/me/player/pause?device_id=${deviceId}`, {
      method: 'PUT'
    });
    return res.ok || res.status === 204;
  }

  async function resume() {
    if (player) {
      try {
        await player.resume();
        log('Resumed via SDK');
        return true;
      } catch (err) {
        log(`SDK resume() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
      method: 'PUT'
    });
    return res.ok || res.status === 204;
  }

  // --- Fix: "Akon next" incorrectly affecting playback / not skipping ---
  // Previously this only hit the Web API `next` endpoint scoped by
  // ?device_id=. If that device wasn't the Connect-API "active" device yet
  // (see transferPlaybackHere above), the call could silently no-op or
  // land on the wrong device. player.nextTrack() talks directly to THIS
  // SDK instance, so it can't be misrouted to another device.
  async function nextTrack() {
    log('Next track requested');
    if (player) {
      try {
        await player.nextTrack();
        log('Skipped to next track via SDK');
        return true;
      } catch (err) {
        log(`SDK nextTrack() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(`https://api.spotify.com/v1/me/player/next?device_id=${deviceId}`, {
      method: 'POST'
    });
    const ok = res.ok || res.status === 204;
    log(ok ? 'Skipped to next track via Web API' : `Next failed (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  async function previousTrack() {
    // Back across Iris's last play (Spotify's previous can't leave the new context).
    // Used by the voice command, the dock button and the keyboard alike.
    if (player && window.IrisContext) {
      const now = await player.getCurrentState().then(IrisContext.trackFromState).catch(() => null);
      const back = IrisContext.backTarget(history, freshUri, now && now.uri);
      if (back) {
        history = history.slice(0, -2); // the target is added again when it plays
        log(`Back to the song before the last play: ${back.name || back.uri}`);
        return playTrack(back.uri, back.albumUri);
      }
    }
    if (player) {
      try {
        await player.previousTrack();
        log('Went to previous track via SDK');
        return true;
      } catch (err) {
        log(`SDK previousTrack() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(`https://api.spotify.com/v1/me/player/previous?device_id=${deviceId}`, {
      method: 'POST'
    });
    return res.ok || res.status === 204;
  }

  // opts.quiet (v6, additive): skip the "Volume set to" log line, which polish.js turns into a
  // toast. Used only by the automatic wake-word duck, so it doesn't toast on every "Iris".
  async function setVolume(percent, opts) {
    const clamped = Math.max(0, Math.min(100, percent));
    const quiet = !!(opts && opts.quiet);

    if (player) {
      try {
        await player.setVolume(clamped / 100);
        if (!quiet) log(`Volume set to ${clamped}% via SDK`);
        return true;
      } catch (err) {
        log(`SDK setVolume() failed, falling back to Web API: ${err.message}`, 'warn');
      }
    }
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(
      `https://api.spotify.com/v1/me/player/volume?volume_percent=${clamped}&device_id=${deviceId}`,
      { method: 'PUT' }
    );
    return res.ok || res.status === 204;
  }

  // Current SDK volume (0-100) so "volume up" is relative to the real level,
  // not a local guess that drifts when volume is changed elsewhere.
  async function getVolume() {
    if (player) {
      try {
        const v = await player.getVolume();
        if (typeof v === 'number') return Math.round(v * 100);
      } catch (err) {
        log(`SDK getVolume() failed: ${err.message}`, 'warn');
      }
    }
    return null;
  }

  // ---- Phase 3: shuffle / repeat (the SDK has no methods for these) ----
  // Web API scoped to this exact device with device_id, like the other fallbacks.
  async function setShuffle(on) {
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(
      `https://api.spotify.com/v1/me/player/shuffle?state=${on ? 'true' : 'false'}&device_id=${deviceId}`,
      { method: 'PUT' }
    );
    const ok = res.ok || res.status === 204;
    log(ok ? `Shuffle ${on ? 'on' : 'off'} requested` : `Shuffle failed (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  // mode: 'track' | 'context' | 'off'
  async function setRepeat(mode) {
    await ensureActiveDevice();
    if (!deviceId) return false;
    const res = await apiRequest(
      `https://api.spotify.com/v1/me/player/repeat?state=${mode}&device_id=${deviceId}`,
      { method: 'PUT' }
    );
    const ok = res.ok || res.status === 204;
    log(ok ? `Repeat ${mode} requested` : `Repeat failed (status ${res.status})`, ok ? 'info' : 'error');
    return ok;
  }

  // ---- Phase 3: verified control ----
  // A 204 only means Spotify accepted the request. Read the SDK's own state afterwards
  // and say "done" only when it matches; idempotent actions get one retry.
  async function readState() {
    if (!player) return null;
    const [state, v] = await Promise.all([
      player.getCurrentState ? player.getCurrentState().catch(() => null) : Promise.resolve(null),
      player.getVolume().catch(() => null)
    ]);
    return { state: state || null, volume: typeof v === 'number' ? Math.round(v * 100) : null };
  }

  const ACTIONS = {
    pause: { run: () => pause(), retry: true },
    resume: { run: () => resume(), retry: true },
    // Not retried: a late state update would turn one skip into two.
    next: { run: () => nextTrack(), retry: false, timeoutMs: 3000 },
    previous: { run: () => previousTrack(), retry: false, timeoutMs: 3000 },
    restart: { run: () => restart(), retry: true },
    volume: { run: (v) => setVolume(v), retry: true },
    shuffle: { run: (on) => setShuffle(on), retry: true },
    repeat: { run: (mode) => setRepeat(mode), retry: true }
  };

  // -> { ok: request accepted, verified: true | false | null (no player state to check) }
  async function control(kind, arg) {
    const a = ACTIONS[kind];
    if (!a) throw new Error(`unknown control: ${kind}`);
    const V = window.IrisVerify;
    if (!V || !player) {
      const ok = (await a.run(arg)) !== false;
      log(`Unverified: ${kind} (no player state to check)`, 'warn');
      return { ok, verified: null };
    }
    const before = await readState();
    const check = V.expectation(kind, arg, before && before.state);
    const attempt = async () => {
      if ((await a.run(arg)) === false) return { ok: false, verified: false };
      return { ok: true, verified: await V.waitFor(check, readState, { timeoutMs: a.timeoutMs || 2000 }) };
    };
    let r = await attempt();
    if (!r.verified && a.retry) {
      log(`Spotify hasn't confirmed ${kind} yet — retrying once`, 'warn');
      r = await attempt();
    }
    log(r.verified ? `Verified: ${kind}` : `Unverified: ${kind} (Spotify state doesn't match)`, r.verified ? 'info' : 'warn');
    return r;
  }

  // Phase 3: confirm a play request landed (play already retries the request itself).
  async function verifyPlaying(kind, uri, beforeState) {
    const V = window.IrisVerify;
    if (!V || !player) return null;
    const ok = await V.waitFor(V.expectation(kind, uri, beforeState), readState, { timeoutMs: 4000 });
    log(ok ? `Verified: playing ${uri}` : `Unverified: ${uri} not playing yet`, ok ? 'info' : 'warn');
    return ok;
  }

  async function currentState() {
    const s = await readState();
    return s ? s.state : null;
  }

  function getDeviceId() {
    return deviceId;
  }

  // Must run inside a user gesture (tap/keypress). Lets the SDK's media element play
  // in browsers with strict autoplay rules. Returns false if the player isn't built yet.
  function activate() {
    if (!player) return false;
    try {
      if (typeof player.activateElement === 'function') player.activateElement();
    } catch (err) {
      log(`activateElement failed: ${err.message}`, 'warn');
    }
    return true;
  }

  return {
    init,
    playTrack,
    playContext,
    playUris,
    seek,
    restart,
    pause,
    resume,
    nextTrack,
    previousTrack,
    setVolume,
    getVolume,
    getDeviceId,
    activate,
    setShuffle,
    setRepeat,
    control,
    verifyPlaying,
    currentState
  };
})();
