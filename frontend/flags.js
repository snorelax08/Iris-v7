/**
 * Iris feature flags (v7). Loaded FIRST, before every other app script.
 *
 * Every module reads these defensively — `(window.IRIS_FLAGS || {})` plus its own
 * default — so deleting this file, or a key in it, falls back to safe behaviour.
 * Flip a value to false to roll that one feature back without touching code.
 * You can also override per browser from the console before reload, e.g.
 *   localStorage.setItem('iris.flags', JSON.stringify({ duck: false }))
 */
(function () {
  var defaults = {
    // Voice (voice.js / app.js)
    fuzzyWake: true,    // B2: accept close mishearings of "Iris" on the first 1-3 words
    nearMiss: true,     // B3: show a dim "Almost heard: ..." line under the eye
    echoCancel: true,   // take the browser's own music out of the microphone (Chrome 135+)
    localSpeech: true,  // recognise speech on this computer once its download is there (Chrome 139+)
    secondEar: true,    // with localSpeech: online recognition listens too, for song names and Hindi
    duck: true,         // B7: lower music to 25% while Iris listens, then restore
    earlyDuck: true,    // lower it as soon as a voice is heard, before "Iris" is recognised (needs echoCancel)
    coldStart: true,    // B11: retry /auth/status and say "Waking the server..."

    // The page (stage.js / stage.css)
    eye3d: true,        // the 3D eye (eye.js); off, or without WebGL2, the 2D eye is used
    tint: true,         // page and iris take their colours from the album cover
    didYouMean: true,   // tappable "Did you mean" options
    firstRun: true,     // 1-2-3 setup steps on first visit
    ambient: true,      // full-screen eye (screen kept awake)
    diagnostics: true,  // help and debug drawer behind the ? icon

    // The eye (eye.js and iris.js frame loops)
    eyeThrottle: true   // B10: ~30 fps when idle/off, no drawing while the tab is hidden
  };
  var overrides = {};
  try {
    overrides = JSON.parse(window.localStorage.getItem('iris.flags') || '{}') || {};
  } catch (e) {
    overrides = {};
  }
  var flags = {};
  var k;
  for (k in defaults) flags[k] = defaults[k];
  for (k in overrides) if (Object.prototype.hasOwnProperty.call(defaults, k)) flags[k] = !!overrides[k];
  window.IRIS_FLAGS = flags;
})();
