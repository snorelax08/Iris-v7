/**
 * IrisVerify (Phase 3): "done" only when Spotify's own player state says so.
 *
 * A control call returning 204 only means Spotify accepted the request, not that the
 * music changed. After each action we read the SDK state (getCurrentState + getVolume)
 * until it matches what the command expects, or give up after a timeout.
 *
 * Pure logic, no SDK or DOM: the browser loads it as window.IrisVerify and the tests
 * load it in Node with a scripted fake state stream (test/verify.test.js).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IrisVerify = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // SDK repeat_mode values.
  const REPEAT = { off: 0, context: 1, track: 2 };

  function trackUris(state) {
    const t = state && state.track_window && state.track_window.current_track;
    if (!t) return [];
    // Relinked tracks report the market's version; linked_from keeps the uri we asked for.
    return [t.uri, t.linked_from && t.linked_from.uri].filter(Boolean);
  }

  // Spotify's "previous" restarts the song when it is a few seconds in, otherwise it
  // goes to the previous track. Either counts as done.
  const RESTARTED_MS = 3000;

  /**
   * expectation(kind, arg, before) -> (snapshot) => boolean
   * snapshot = { state: SDK state or null, volume: 0-100 or null }
   * before   = SDK state read just before the action (or null).
   */
  function expectation(kind, arg, before) {
    const beforeUri = trackUris(before)[0] || null;
    switch (kind) {
      case 'pause':
        return (s) => !!s.state && s.state.paused === true;
      case 'resume':
        return (s) => !!s.state && s.state.paused === false;
      case 'next':
        return (s) => !!s.state && !!beforeUri && trackUris(s.state)[0] !== beforeUri;
      case 'previous':
        return (s) => !!s.state && !!beforeUri &&
          (trackUris(s.state)[0] !== beforeUri || s.state.position < RESTARTED_MS);
      case 'restart':
        return (s) => !!s.state && s.state.position < RESTARTED_MS;
      case 'volume':
        return (s) => typeof s.volume === 'number' && Math.abs(s.volume - arg) <= 2;
      case 'shuffle':
        return (s) => !!s.state && s.state.shuffle === !!arg;
      case 'repeat':
        return (s) => !!s.state && s.state.repeat_mode === REPEAT[arg];
      case 'play_track':
        return (s) => !!s.state && trackUris(s.state).includes(arg);
      case 'play_context':
        // The SDK reports context.uri for albums and playlists; for an artist it may not,
        // so a new track starting also counts.
        return (s) => !!s.state && (
          (s.state.context && s.state.context.uri === arg) ||
          (!!trackUris(s.state)[0] && trackUris(s.state)[0] !== beforeUri && s.state.paused === false)
        );
      default:
        throw new Error(`unknown verify kind: ${kind}`);
    }
  }

  /**
   * Poll read() until check(snapshot) is true. -> Promise<boolean>
   * opts: { timeoutMs, everyMs, sleep, now } (sleep/now injectable for tests).
   */
  async function waitFor(check, read, opts) {
    const o = opts || {};
    const timeoutMs = o.timeoutMs || 2000;
    const everyMs = o.everyMs || 150;
    const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const now = o.now || (() => Date.now());
    const end = now() + timeoutMs;
    for (;;) {
      let snap = null;
      try { snap = await read(); } catch (e) { snap = null; }
      if (snap && check(snap)) return true;
      if (now() >= end) return false;
      await sleep(everyMs);
    }
  }

  return { expectation, waitFor, REPEAT, RESTARTED_MS };
});
