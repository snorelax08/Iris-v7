/**
 * VoiceControl
 * Wraps the browser's Web Speech API (browser-native; no cloud/paid SDK added).
 *
 * Hands-free flow for Iris:
 *  - The mic opens when start() is called (app.js calls it on load) and stays open.
 *    Whenever the browser ends a recognition session it is restarted automatically.
 *  - Saying "Iris" enters the listening phase the moment the word appears in an
 *    INTERIM transcript, so the eye reacts while the user is still talking.
 *  - "Iris play Believer" in one breath works exactly as before. "Iris" + a pause
 *    opens a short window in which the next utterance is taken as the command.
 *  - Background music can keep the recognizer from ever closing an utterance. Once
 *    words FOLLOW the wake word, the utterance is closed for the user after a short
 *    settle (stop() makes the recognizer return a final result), then recognition
 *    restarts by itself. A bare "Iris" is never force-closed (v6, see B4 below).
 *  - Phases are broadcast as `akon:phase` { phase: off|idle|listening|thinking|speaking }.
 *    They are UI-only; command handling is unchanged (callback(command, transcript, alts)).
 *
 * v6 (voice reliability):
 *  - B1 "iris iris" collapses to one wake word (it used to play the song "Iris").
 *  - B2 fuzzy wake on the first 1-3 words only (flag fuzzyWake), guarded by a stoplist
 *       and, for anything that is not an exact wake word, by an explicit command intent.
 *  - B3 every final transcript is logged (misses rate-limited); near-misses emit
 *       `iris:near-miss` so the UI can show "Almost heard: ...".
 *  - B4 no forced stop() after a bare wake word.
 *  - B5 the final dropping the wake word that the interim had no longer loses the command.
 *  - B6 audio-capture / InvalidStateError retries with backoff, a stall watchdog, and a
 *       250 ms minimum restart delay. Only a real permission denial keeps the mic off.
 *  - B8 listenNow() / cancelListening(): tap-to-talk with no wake word.
 *
 * Works best in Chrome/Edge (desktop). Safari/Firefox support is limited.
 */
const VoiceControl = (() => {
  // en-IN (not en-US): Indian-English recognition transcribes Hinglish titles
  // ("kesariya", "tum hi ho") far closer to Spotify's romanized titles than en-US.
  // Override with window.AKON_SPEECH_LANG = 'en-US' if most users are not in India.
  const LANG = window.AKON_SPEECH_LANG || 'en-IN';

  // Wake word is "Iris". Recognizers sometimes hear a near-miss, so a few are accepted.
  // "akon" is deliberately NOT here any more: it is now just an artist name, so
  // "Iris play Lonely by Akon" keeps Akon inside the command.
  const WAKE_WORDS = "iris(?:['’]s)?|irish|irris|irus|ires|ira['’]?s|eyeris";
  const WAKE_RE = new RegExp(`\\b(${WAKE_WORDS})\\b`);
  // B1: repeated LEADING wake words ("iris iris ...") collapse into one wake.
  const LEADING_WAKE_RE = new RegExp(`^(?:${WAKE_WORDS})\\b[\\s,.!?]*`);

  // B2: fuzzy wake. Applies only to the first 1-3 words and only to words of 4+ letters
  // within edit distance 1 of "iris"/"irish". Names and real words that sit that close
  // are excluded, and a fuzzy match must be bare or followed by an explicit command
  // ("eris play x" wakes, "eris is a goddess" does not). Tuned against test/voice.test.js.
  const FUZZY_STOP = new Set(['kris', 'cris', 'chris', 'tris', 'pris', 'bris', 'trish', 'idris', 'isis', 'ibis', 'irks', 'iron', 'aries', 'ares']);
  const FUZZY_JOINED = new Set(['ayris', 'airis', 'ayeris', 'eyris', 'aeris', 'eres']);
  const FUZZY_SPLIT = [['i', 'wish'], ['eye', 'ris'], ['i', 'ris'], ['ai', 'ris'], ['aye', 'ris']];
  // Heard for "Iris" in the user's recordings (2026-12-23), but too common to wake without a command.
  const FUZZY_WITH_COMMAND = new Set(['rs', 'paris']);
  const LEAD_FILLER = new Set(['hey', 'hi', 'ok', 'okay', 'oh', 'yo', 'hello', 'so', 'and']);

  // What the on-device recognizer is told to expect.
  const LOCAL_PHRASES = ['iris', 'iris pause', 'iris next', 'iris play', 'iris stop', 'pause', 'next', 'stop'];

  // The second listener (see startEar).
  const EAR_LANG = 'hi-IN';      // it writes Hindi names right, and heard "pause" where English heard nothing
  const EAR_RENEW_MS = 20000;    // an online session gets worse the longer it runs
  const EAR_WAIT_MS = 2000;      // how long a song name waits for the online recognizer
  const EAR_LATE_MS = 5000;      // on a slow network its words for a command can come this late
  const SAME_MS = 1500;          // both recognizers hear the same words within this time

  const WINDOW_MS = 8000;        // after a bare "Iris": how long the next utterance counts as the command
  const SETTLE_MS = 1400;        // interim text unchanged this long after the wake word -> close the utterance
  const FINAL_MS = 700;          // after closing an utterance: how long to wait for the final text ...
  const FINAL_ONLINE_MS = 2000;  // ... which takes longer over the network
  const MAX_UTTERANCE_MS = 7000; // hard cap once awake (music can keep an utterance open indefinitely)
  const RESPOND_MS = 2200;       // how long the responding ("speaking") phase shows before idle
  const MIN_RESTART_MS = 250;    // B6: never hammer start() back-to-back
  const STALL_MS = 25000;        // B6: no recognizer events for this long -> assume it died silently
  const WATCHDOG_EVERY_MS = 5000;
  const DEAF_MS = 4000;          // a voice in our microphone but no words for this long -> Chrome is stuck
  const DEAF_REST_MS = 15000;    // at most one restart for that reason per this interval
  const MISS_LOG_MS = 1500;      // B3: at most one "no wake word" log line per this interval

  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  let recognition = null;
  let enabled = false;          // mic should be running
  let blocked = false;          // browser refused the mic (permission / no gesture / no device)
  let onCommandCallback = null;

  let phase = 'off';
  let windowUntil = 0;          // command window after the wake word
  let wakeIdx = -1;             // result index whose interim contained the wake word
  let pending = null;           // { idx, text, cmd } unfinalized interim we are waiting on
  let settleTimer = null;
  let capTimer = null;
  let phaseTimer = null;
  let restartTimer = null;
  let restartDelay = 0;
  let sessionHadError = false;
  let cmdSeq = 0;

  let running = false;          // B6: between onstart and onend
  let lastEventAt = 0;          // B6: any recognizer event (watchdog input)
  let watchdogTimer = null;
  let deafTimer = null;
  let deafAt = -DEAF_REST_MS;    // last restart because of a voice without words
  let captureFails = 0;         // B6: consecutive audio-capture errors
  let recoverTimer = null;
  let missLogAt = 0;
  let wakeFuzzy = false;        // the wake on wakeIdx was a fuzzy match or in mid-sentence
  let everStarted = false;      // B6: a session has really started since start() (watchdog gate)
  let recovering = false;       // B6: automatic audio-capture retry in flight
  let missSuppressed = 0;
  let mic = null;               // our own microphone track, with the music filtered out
  let micAsk = 0;               // newest openMic() call
  let micPending = 0;           // the openMic() call Chrome has not answered yet
  let micRefused = false;       // the recognizer would not take our track: use its own microphone
  let ear = null;               // the online recognizer that runs beside the on-device one
  let earTimer = null;
  let earUtt = null;            // { idx, at, texts, final }: the newest words it heard
  let earLastAt = 0;
  let earOwed = null;           // { command, until }: ran on-device before the online recognizer wrote anything
  let held = null;              // a song request waiting for the online recognizer
  let localUtt = { idx: -1, at: 0 }; // the utterance the main recognizer is in, and when it began
  let wokeAt = 0;               // when the command window last opened
  let commandAt = -1e9;         // when a command last ran
  let earCommandAt = -1e9;      // when one last ran on the online recognizer's word
  let restartFails = 0;         // start() refusals in a row
  let build = null;             // makes a fresh recognizer (set by init)
  let local = false;            // use Chrome's on-device recognizer
  let localAborts = 0;          // on-device sessions aborted in a row, without a word
  const noted = new Set();      // recognizer conditions already logged since words last arrived

  const dlog = (msg, level) => window.AkonDebug && window.AkonDebug.log(msg, level);
  const emit = (name, detail) => {
    try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* UI only */ }
  };
  const flag = (key, dflt) => {
    const f = window.IRIS_FLAGS || {};
    return Object.prototype.hasOwnProperty.call(f, key) ? !!f[key] : dflt;
  };
  const touch = () => { lastEventAt = Date.now(); };
  // "Iris can't hear me" (2026-12-22) left no trace: these conditions were ignored or only in
  // the console. Log each once until words arrive, so silence does not flood the debug panel.
  const note = (msg, level) => { if (!noted.has(msg)) { noted.add(msg); dlog(msg, level); } };

  function setPhase(next, extra) {
    phase = next;
    emit('akon:phase', Object.assign({ phase: next }, extra || {}));
  }

  function init(onCommand) {
    onCommandCallback = onCommand;

    if (!Recognition) {
      alert('Speech recognition is not supported in this browser. Please use Chrome or Edge.');
      return false;
    }

    build = () => {
      recognition = new Recognition();
      if (local) {
        recognition.processLocally = true;
        // Only the on-device recognizer can be told what to expect; the online one refuses phrases.
        if (window.SpeechRecognitionPhrase) recognition.phrases = LOCAL_PHRASES.map((p) => new window.SpeechRecognitionPhrase(p, 5));
      }
      recognition.continuous = true;
      // Interim results let the wake word switch the UI to "listening" immediately,
      // instead of only after the whole sentence has been finalized.
      recognition.interimResults = true;
      recognition.lang = LANG;
      recognition.maxAlternatives = 4; // alternates are fed to the resolver as extra readings

      recognition.onresult = handleResult;

      recognition.onstart = () => {
        sessionHadError = false;
        running = true;
        localUtt = { idx: -1, at: 0 }; // result indices restart with every session
        startEar();
        everStarted = true;
        touch();
      };

      // B6: audio actually flowing = the mic works again; clear a "No microphone found" state.
      recognition.onaudiostart = () => {
        touch();
        // Ignore a late audiostart from a session that already failed (seen in the smoke
        // harness: it arrived after audio-capture and cancelled the recovery).
        if (!enabled) return;
        recovering = false;
        if (captureFails) {
          captureFails = 0;
          blocked = false;
          dlog('Microphone available again');
          if (phase === 'off' && enabled) setPhase('idle');
        }
      };
      recognition.onsoundstart = () => { touch(); note('Microphone: sound detected'); };
      recognition.onspeechstart = () => { touch(); note('Microphone: speech detected, waiting for words'); };

      recognition.onerror = (event) => {
        touch();
        // "no-speech" and "aborted" are normal/expected in continuous mode — ignore quietly
        if (event.error === 'no-speech' || event.error === 'aborted') {
          if (enabled) note(`Recognizer: ${event.error}`);
          // A damaged download says "available" but aborts every session (SEBAS, 2026-12-23).
          if (enabled && local && event.error === 'aborted' && ++localAborts >= 3) {
            dlog('On-device speech keeps stopping', 'warn');
            useLocal(false);
          }
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          if (mic && mic.readyState === 'live') {
            // We hold the microphone, so it isn't blocked: this browser refuses our track.
            // onend starts the next session on the recognizer's own microphone.
            micRefused = true;
            closeMic();
            dlog(`Recognizer refused the echo-cancelled microphone (${event.error}); using its own`, 'warn');
            return;
          }
          // Hands-free can't override a browser mic refusal. Stay off (no restart loop)
          // until the user allows the mic or presses "Turn on microphone".
          enabled = false;
          blocked = true;
          clearTimers();
          clearTimeout(recoverTimer);
          stopWatchdog();
          dlog(`Microphone unavailable (${event.error})`, 'warn');
          setPhase('off', { reason: 'blocked' });
          return;
        }
        if (local && (event.error === 'language-not-supported' || event.error === 'phrases-not-supported')) {
          dlog(`On-device speech stopped working (${event.error})`, 'warn');
          useLocal(false);
          return;
        }
        if (event.error === 'audio-capture') {
          // B6: one capture glitch (device switch, Bluetooth reconnect) used to turn the mic
          // off for good. Show "No microphone found", but keep retrying with backoff.
          enabled = false;
          blocked = true;
          clearTimers();
          closeMic();
          captureFails++;
          const wait = Math.min(1000 * Math.pow(2, captureFails - 1), 30000);
          dlog(`Microphone unavailable (audio-capture) — retrying in ${Math.round(wait / 1000)}s`, 'warn');
          setPhase('off', { reason: 'no-mic' });
          clearTimeout(recoverTimer);
          recoverTimer = setTimeout(() => {
            if (enabled) return; // already running again (mute and permission denial clear this timer)
            startRecognizer(true);
          }, wait);
          return;
        }
        sessionHadError = true;
        note(`Recognizer error: ${event.error}`, 'warn');
        console.warn('Speech recognition error:', event.error);
      };

      // Browsers end recognition sessions on silence, on errors and after a time limit.
      // Restart so listening is continuous; back off if sessions keep failing (e.g. offline).
      recognition.onend = () => {
        running = false;
        touch();
        // An utterance we were waiting on ended without a final result: use its last interim
        // text — but only if it carries a command. A bare wake word left over from a window
        // that already lapsed must not re-open listening (v5 replayed it).
        if (enabled && pending) {
          const p = pending;
          pending = null;
          const r = interpret(p.text, awake());
          if (r && r.command) handleFinal([p.text], p.idx);
        }
        wakeIdx = -1; // result indices restart with every session
        if (!enabled) return;
        restartDelay = sessionHadError ? Math.min(Math.max(500, restartDelay * 2), 8000) : MIN_RESTART_MS;
        scheduleRestart();
      };
    };
    build();
    localSpeech().then((status) => { if (status === 'available') useLocal(true); });

    return true;
  }

  // Chrome 139+ can recognise speech on this computer. Over music it got 12 of 12 test commands
  // right where the online recognizer got 3 (SEBAS, computer voices, 2026-12-23). It needs a
  // download, so it is used only once the user has asked for that.
  // -> 'available' | 'downloadable' | 'downloading' | 'unavailable'
  function localSpeech() {
    if (!flag('localSpeech', true) || !Recognition || !Recognition.available) return Promise.resolve('unavailable');
    return Recognition.available({ langs: [LANG], processLocally: true }).catch(() => 'unavailable');
  }

  // Call from a click: Chrome refuses the download otherwise. -> true when it is ready and in use
  function downloadSpeech() {
    return Recognition.install({ langs: [LANG], processLocally: true }).then((done) => {
      if (done) useLocal(true);
      return done;
    }, (err) => {
      dlog(`On-device speech download failed (${err.name})`, 'warn');
      return false;
    });
  }

  function useLocal(on) {
    if (local === on) return;
    local = on;
    localAborts = 0;
    dlog(`Speech recognition: ${on ? 'on this device' : 'online'}`);
    replaceRecognizer();
    if (!on) stopEar();
    if (!enabled) return;
    restartDelay = MIN_RESTART_MS;
    scheduleRestart();
  }

  // ---------------------------------------------------------------- the second listener
  // On-device recognition hears "Iris, pause" over music but not Hindi: "Kesariya" came back as
  // "case area" and "gaana roko" as "gunnaroko" (real voice test, 2026-12-23), which the online
  // recognizer in Hindi gets right (in English it wrote "quesaria" too, replay of a real voice). So
  // that one listens to the same microphone track, and hindi.js turns its text into Latin letters.
  // Fixed commands
  // run on whichever hears them first; a song name waits up to EAR_WAIT_MS for the online words.

  function startEar() {
    if (ear) return; // keeps its renew timer: clearing it on every restart of the main recognizer let one session run for minutes, until it went silent
    clearTimeout(earTimer);
    if (!enabled || !local || !flag('secondEar', true) || !mic || mic.readyState !== 'live') return;
    const r = new Recognition();
    let wait = MIN_RESTART_MS;
    r.continuous = true;
    r.interimResults = true;
    r.lang = EAR_LANG;
    r.maxAlternatives = 4;
    r.onresult = (event) => { if (ear === r) handleEar(event); };
    r.onerror = (event) => {
      if (event.error === 'no-speech' || ear !== r) return;
      wait = 8000; // offline, for example: the on-device recognizer carries on alone
      note(`Online recognizer: ${event.error}`, 'warn');
    };
    r.onend = () => {
      if (ear !== r) return;
      ear = null;
      earTimer = setTimeout(startEar, wait);
    };
    ear = r;
    earLastAt = Date.now();
    if (earUtt) earUtt.idx = -1; // result indices restart: the first words here are new, not those of the last command
    earTimer = setTimeout(function renew() {
      if (phase !== 'idle' || held || Date.now() - earLastAt < 3000) { earTimer = setTimeout(renew, 1000); return; }
      stopEar();
      startEar();
    }, EAR_RENEW_MS);
    try { r.start(mic); } catch (e) { ear = null; clearTimeout(earTimer); earTimer = setTimeout(startEar, 8000); }
  }

  function stopEar() {
    clearTimeout(earTimer);
    const r = ear;
    ear = null;
    earUtt = null;
    if (r) { try { r.abort(); } catch (e) { /* ignore */ } }
  }

  function handleEar(event) {
    earLastAt = Date.now();
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      if (!earUtt || earUtt.idx !== i) {
        earUtt = { idx: i, at: Date.now(), late: earOwed && Date.now() < earOwed.until ? earOwed.command : null };
      }
      earUtt.texts = Array.from(res, (a) => window.IrisHindi.toLatin(a.transcript).toLowerCase()).filter(Boolean);
      earUtt.final = res.isFinal;
      if (!earUtt.texts.length) continue;
      if (earUtt.at < commandAt + SAME_MS) { // words of a command that already ran
        if (res.isFinal && earOwed) isLate(earUtt.texts, earOwed.command); // they came: the next ones are new
        continue;
      }
      if (held) {
        if (res.isFinal && earWords(held.at, held.command)) releaseHeld();
      } else if (earUtt.late && (!res.isFinal || isLate(earUtt.texts, earUtt.late))) {
        // Slow network: "next" ran on-device already, and these late words would run it again.
      } else if (res.isFinal) {
        earCommand(earUtt.texts);
      } else {
        const w = findWake(earUtt.texts[0]);
        // Chrome can send the end of a sentence as a result of its own ("... her family is" + "Irish").
        const sentenceGoesOn = i > 0 && !event.results[i - 1].isFinal;
        if (w && w.kind === 'exact' && !sentenceGoesOn) earWake(earUtt.texts[0]);
      }
    }
  }

  // Are these the words of a command that already ran? A bare "Iris" may be their first part.
  function isLate(texts, ran) {
    const w = findWake(texts[0]);
    const words = once(w ? w.rest : tidy(texts[0]));
    if (!words) return true;
    earOwed = null;
    const type = (t) => window.AkonIntent.extractIntent(t).type;
    return isControl(ran) ? isControl(words) && type(words) === type(ran) : soundsAlike(words, ran);
  }

  function earWake(text) {
    logWake(text);
    // What the on-device recognizer is still writing is the sentence with "Iris" in it, not the
    // command after it: a whole sentence of ordinary talk went to the song search.
    if (localUtt.open && wakeIdx !== localUtt.idx) {
      wakeIdx = localUtt.idx;
      wakeFuzzy = false;
    }
    enterListening();
  }

  // The online recognizer finished a sentence that the on-device one has not acted on.
  function earCommand(texts) {
    const readings = texts.map((t) => {
      const w = findWake(t);
      if (w && acceptWake(w, true)) return { wake: true, command: w.rest, sure: w.kind === 'exact' || clearCommand(w.rest) };
      const command = awake() ? stripWakeResidue(tidy(t)) : '';
      return { command, sure: !!command && clearCommand(command) }; // no "Iris" in it: only a clear command
    });
    // A plain "iris" with "iris ai" as a lower reading is only "Iris" (replay, 2026-12-23).
    const bare = readings[0].wake && !readings[0].command;
    const hit = readings.find((r) => r.command && (bare ? clearCommand(r.command) : r.sure));
    if (!hit) {
      if (readings.some((r) => r.wake && !r.command)) earWake(texts[0]);
      else if (awake()) dlog(`Online recognition heard "${texts.join(' / ').slice(0, 80)}", not a clear command`);
      return;
    }
    // A fixed command the on-device recognizer is still finishing beats a song name.
    const heard = isControl(once(hit.command)) ? once(hit.command) : hit.command; // "pause pause" went to the song search
    const command = pending && isControl(pending.cmd) ? once(pending.cmd) : heard;
    const device = pending ? pending.cmd : ''; // English names are right there ("believer", not "bilivar")
    pending = null;
    wakeIdx = -1;
    clearTimeout(settleTimer);
    clearTimeout(capTimer);
    capTimer = null;
    dlog('The online recognizer heard it');
    earCommandAt = Date.now();
    // The on-device recognizer may still have this sentence open and add the next one to it, which
    // ranAlready() would throw away as well (replay of a real voice, 2026-12-23). Start it afresh.
    if (localUtt.open) {
      replaceRecognizer();
      restartDelay = MIN_RESTART_MS;
      scheduleRestart();
    }
    dispatchCommand(command, texts[0], [...new Set([device, ...readings.map((r) => r.command)])].filter((c) => c && c !== command));
  }

  // The consonants say if two spellings are one sound: "case area" and "kesariya" are "ksr".
  function soundsAlike(a, b) {
    const bones = (t) => tokens(t).join(' ').replace(/^play /, '').replace(/[aeiouyh ]/g, '').replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/(.)\1+/g, '$1');
    const x = bones(a);
    const y = bones(b);
    return lev(x, y) <= Math.max(x.length, y.length) / 2;
  }

  // -> what it heard in the utterance that began at `since`, without "Iris"; null when nothing.
  // Without "Iris" the words must sound like `heard`: over loud music it sent back the singing
  // instead of "play believer" (SEBAS, 2026-12-23).
  function earWords(since, heard) {
    if (!earUtt || earUtt.at < since - SAME_MS || earUtt.at < commandAt + SAME_MS) return null;
    const words = earUtt.texts.map((t) => {
      const w = findWake(t);
      if (w) return acceptWake(w) ? w.rest : '';
      const words = stripWakeResidue(tidy(t));
      if (!soundsAlike(words, heard)) return '';
      return /^play /.test(heard) && !/^play /.test(words) ? `play ${words}` : words;
    }).filter(Boolean);
    return words.length ? words : null;
  }

  // Fixed commands run at once. A song name waits for the online recognizer's spelling.
  function runCommand(command, transcript, alternatives) {
    clearHeld();
    if (isControl(once(command))) command = once(command);
    if (!ear || isControl(command)) { dispatchCommand(command, transcript, alternatives); return; }
    // The Hindi words may have come well before the on-device ones: any since "Iris" count.
    held = { command, transcript, alternatives, at: phase === 'listening' ? Math.min(localUtt.at, wokeAt) : localUtt.at };
    if (earUtt && earUtt.final && earWords(held.at, held.command)) { releaseHeld(); return; }
    if (phase === 'listening') armWindow(EAR_WAIT_MS + 500);
    held.timer = setTimeout(releaseHeld, EAR_WAIT_MS);
  }

  function clearHeld() {
    if (held) clearTimeout(held.timer);
    held = null;
  }

  function releaseHeld() {
    const h = held;
    const words = earWords(h.at, h.command);
    clearHeld();
    if (!words) { dispatchCommand(h.command, h.transcript, h.alternatives); return; }
    if (words[0] !== h.command) dlog(`Online recognition heard "${words[0]}", on-device "${h.command}"`);
    dispatchCommand(words[0], h.transcript, [...new Set([h.command, ...words.slice(1), ...h.alternatives])].filter((t) => t !== words[0]));
  }

  // The recognizer's own microphone has no echo cancelling: with music at 70% it heard one endless
  // sound and returned no words for minutes (real log, 2026-12-22). Chrome 135+ accepts a track in
  // start(), and echo cancelling takes the browser's own playback out of it. Older browsers ignore
  // the argument; without a track the recognizer opens the microphone itself, as before.
  function openMic() {
    const md = window.navigator && window.navigator.mediaDevices;
    if (micRefused || !flag('echoCancel', true) || !md || !md.getUserMedia) return null;
    if (mic && mic.readyState === 'live') return null;
    const ask = ++micAsk;
    micPending = ask;
    return md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then((stream) => {
      if (micPending === ask) micPending = 0;
      const track = stream.getAudioTracks()[0];
      if (ask !== micAsk || !enabled) { track.stop(); return false; } // muted or asked again meanwhile
      mic = track;
      emit('iris:mic', { track });
      const on = !track.getSettings || track.getSettings().echoCancellation;
      dlog(`Microphone: echo cancelling ${on ? 'on' : 'not available on this device'}`);
      return true;
    }, (err) => {
      if (micPending === ask) micPending = 0;
      // The recognizer reports a blocked or missing microphone itself, with the right message.
      dlog(`Microphone: no echo cancelling (${err.name})`, 'warn');
      return ask === micAsk;
    });
  }

  function closeMic() {
    micAsk++;
    micPending = 0;
    if (mic) { mic.stop(); emit('iris:mic', { track: null }); }
    mic = null;
  }

  function startSession() {
    if (mic && mic.readyState === 'live') recognition.start(mic);
    else recognition.start();
  }

  // Chrome can leave a recognizer stuck: abort() never ends it and start() refuses for good.
  // Retrying the same one left Iris deaf until a reload, so drop it and make another.
  function replaceRecognizer() {
    const old = recognition;
    ['onresult', 'onstart', 'onaudiostart', 'onsoundstart', 'onspeechstart', 'onerror', 'onend'].forEach((k) => { old[k] = null; });
    try { old.abort(); } catch (e) { /* ignore */ }
    running = false;
    pending = null;
    wakeIdx = -1;
    restartFails = 0;
    build();
  }

  function scheduleRestart() {
    clearTimeout(restartTimer);
    restartTimer = setTimeout(async () => {
      // Whoever asked for the microphone starts the session. Starting now, at page load, left Iris
      // without echo cancelling and without the online recognizer.
      if (!enabled || running || micPending) return;
      // The track ends when the device goes away (unplugged, Bluetooth): get another one.
      if (mic && mic.readyState !== 'live') {
        const ask = openMic();
        if (ask && !(await ask)) return;
      }
      try {
        startSession();
        restartFails = 0;
      } catch (e) {
        // B6: InvalidStateError while we believe the recognizer is NOT running means a
        // session is half-closed; retry with backoff instead of swallowing it (v5 gave up).
        if (e && e.name === 'InvalidStateError' && running) return;
        restartDelay = Math.min(Math.max(500, restartDelay * 2), 8000);
        dlog(`Recognizer restart failed (${(e && e.name) || 'error'}) — retrying in ${restartDelay} ms`, 'warn');
        if (++restartFails >= 3) replaceRecognizer();
        scheduleRestart();
      }
    }, Math.max(MIN_RESTART_MS, restartDelay));
  }

  // B6: a recognizer can die without ever firing onend/onerror (seen after sleep/resume and
  // device switches). If nothing at all has happened for STALL_MS, abort and restart it.
  function startWatchdog() {
    clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(function check() {
      if (!enabled) return;
      // Not before the first real session: Chrome may be showing the permission prompt.
      if (everStarted && Date.now() - lastEventAt > STALL_MS) {
        dlog('Recognizer stalled (no events) — restarting it', 'warn');
        touch();
        replaceRecognizer();
        restartDelay = MIN_RESTART_MS;
        scheduleRestart();
      }
      watchdogTimer = setTimeout(check, WATCHDOG_EVERY_MS);
    }, WATCHDOG_EVERY_MS);
  }
  function stopWatchdog() {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
    clearTimeout(deafTimer);
    deafTimer = null;
  }

  // "Iris, pause" said again and again into a recognizer that had gone silent (real log,
  // 2026-12-23): Chrome sends no event for that, and the watchdog needs 25 s. voicelevel.js hears
  // the voice in the same microphone, so a voice without any words is enough to start a new one.
  function onTalking() {
    if (!enabled || !running || deafTimer || Date.now() - deafAt < DEAF_REST_MS) return;
    deafTimer = setTimeout(() => {
      deafTimer = null;
      if (!enabled || !running) return;
      deafAt = Date.now();
      dlog('Heard a voice but Chrome sent no words — restarting the recognizer', 'warn');
      touch();
      replaceRecognizer();
      restartDelay = MIN_RESTART_MS;
      scheduleRestart();
      if (phase === 'listening') armWindow(WINDOW_MS); // "Iris" was heard: the retry needs only the command
    }, DEAF_MS);
  }
  window.addEventListener('iris:talking', onTalking);

  function clearTimers() {
    clearTimeout(settleTimer);
    clearTimeout(capTimer);
    clearTimeout(phaseTimer);
    clearTimeout(restartTimer);
    capTimer = null;
  }

  // ---------------------------------------------------------------- wake word matching

  function lev(a, b) {
    const d = [];
    for (let j = 0; j <= b.length; j++) d[j] = j;
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0];
      d[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const t = d[j];
        d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = t;
      }
    }
    return d[b.length];
  }

  function tokens(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9'’ऀ-ॿ\s]/g, ' ').split(/\s+/).filter(Boolean);
  }

  function tidy(text) {
    return String(text || '')
      .trim()
      .replace(/^[,.!?\s]+/, '')
      .replace(/[.,!?]+$/, '')
      .trim();
  }

  // Collapse ONLY when the repeat is a stutter: "iris iris" (nothing after) or
  // "iris iris play x" (a clear command after). "Iris, Iris by Goo Goo Dolls" and
  // "Iris, Irish Rover" keep the song title, exactly as v5 did.
  function collapseLeadingWake(rest) {
    const original = tidy(rest);
    let r = original;
    let m;
    while ((m = LEADING_WAKE_RE.exec(r))) r = tidy(r.slice(m[0].length));
    if (r === original) return r;
    return !r || explicitCommand(r) ? r : original;
  }

  const allFiller = (toks) => toks.every((t) => LEAD_FILLER.has(t));

  // "pause pause" -> "pause". The on-device recognizer often writes a word twice.
  const once = (text) => { const m = /^(.+?)(?: \1)+$/.exec(text); return m ? m[1] : text; };

  // A real command, not just words: "play x", "pause", "volume up" — but not an implicit
  // song guess like "you were here". Used to keep fuzzy wakes from firing on chatter.
  function explicitCommand(text) {
    try {
      if (!window.AkonIntent) return false;
      const i = window.AkonIntent.extractIntent(once(text));
      return !!i && i.type !== 'unknown' && !(i.type === 'play_song' && i.implicit);
    } catch (e) {
      return false;
    }
  }

  // Singing before "Iris" goes on after it: "... iris next song falling stars" is "next song".
  function dropSinging(rest) {
    if (explicitCommand(rest)) return rest;
    const tk = tokens(rest);
    for (let n = Math.min(3, tk.length); n; n--) {
      const lead = tk.slice(0, n).join(' ');
      if (explicitCommand(lead) && window.AkonIntent.extractIntent(lead).type !== 'play_song') return lead;
    }
    return rest;
  }

  // Pause, next, volume...: anything but a request for music.
  function isControl(text) {
    if (!text || !clearCommand(text)) return false;
    const i = window.AkonIntent.extractIntent(text);
    return !/^(play_|discover)/.test(i.type) || i.implicit; // implicit + clear = a misheard "pause"
  }

  // explicitCommand(), or a word Chrome is known to write for "pause" ("pose", "paul").
  function clearCommand(text) {
    if (explicitCommand(text)) return true;
    return !!window.IrisContext && !!window.IrisContext.misheard(window.AkonIntent.extractIntent(text), [], []).misheard;
  }

  function fuzzyToken(t) {
    const w = t.replace(/['’]s$/, '');
    if (FUZZY_JOINED.has(w)) return true;
    if (w.length < 4 || FUZZY_STOP.has(w)) return false;
    return lev(w, 'iris') <= 1 || lev(w, 'irish') <= 1;
  }

  // -> { kind: 'exact'|'mid'|'fuzzy', before, rest, split } or null (no wake candidate at all)
  function findWake(text) {
    const m = WAKE_RE.exec(text);
    if (m) {
      const before = tidy(text.slice(0, m.index));
      const rest = collapseLeadingWake(text.slice(m.index + m[0].length));
      // The on-device recognizer writes "a iris" for "Iris"; as mid-sentence, "gaana roko" after it
      // was thrown away (real voice test, 2026-12-23).
      if (allFiller(tokens(before)) || (m[0] === 'iris' && before === 'a')) return { kind: 'exact', before, rest };
      return { kind: 'mid', word: m[0], before, rest: m[0] === 'iris' ? dropSinging(rest) : rest };
    }
    if (!flag('fuzzyWake', true)) return null;
    const tk = tokens(text);
    for (let p = 0; p < Math.min(3, tk.length); p++) {
      if (!allFiller(tk.slice(0, p))) break;
      const pair = FUZZY_SPLIT.find(([a, b]) => tk[p] === a && tk[p + 1] === b);
      if (pair) return { kind: 'fuzzy', split: true, before: tk.slice(0, p).join(' '), rest: collapseLeadingWake(tk.slice(p + 2).join(' ')) };
      if (FUZZY_WITH_COMMAND.has(tk[p])) return { kind: 'fuzzy', split: true, before: tk.slice(0, p).join(' '), rest: collapseLeadingWake(tk.slice(p + 1).join(' ')) };
      if (fuzzyToken(tk[p])) return { kind: 'fuzzy', split: false, before: tk.slice(0, p).join(' '), rest: collapseLeadingWake(tk.slice(p + 1).join(' ')) };
    }
    return null;
  }

  function acceptWake(w, final) {
    if (!w) return false;
    if (w.kind === 'exact') return true;
    // Other words came first: singing, or people talking. "... iris pause" is for Iris,
    // "I love Irish music so much" is not.
    // With nothing after it yet and the text not final, only a sound or two may stand before it
    // ("add iris", "it is iris"). In ordinary talk "Vision Rx" was "vision iris" for a moment, and
    // "whatever iris" came up too (real voice, 2026-12-23).
    if (w.kind === 'mid') return w.rest ? clearCommand(w.rest) : w.word === 'iris' && (final || tokens(w.before).join('').length <= 5);
    if (!w.rest) return !w.split;      // bare "eris" yes; bare "i wish" no
    return explicitCommand(w.rest);
  }

  // -> { wake: bool, command: string, near?: bool } or null when not addressed to Iris.
  function interpret(text, awakeNow, final) {
    const w = findWake(text);
    if (w && acceptWake(w, final)) {
      // Inside a command window, "play iris" / "play iris by goo goo dolls" is a song
      // request that happens to contain the wake word, not a fresh wake.
      const wordsBefore = tokens(w.before);
      if (awakeNow && wordsBefore.length && !allFiller(wordsBefore)) return { wake: false, command: tidy(text) };
      return { wake: true, command: w.rest };
    }
    if (awakeNow) return { wake: false, command: tidy(text) };
    return w ? { wake: false, command: '', near: true } : null;
  }

  // Text after the wake word, used for the recognizer's alternative readings.
  function afterWake(text) {
    const w = findWake(text);
    return w && acceptWake(w) ? w.rest : null;
  }

  // B5: the final dropped the wake word the interim had ("iris play x" -> "i risk play x").
  // Strip a leading 1-2 word prefix that sounds like the wake word (edit distance <= 3).
  function recoverDropped(text, lastInterimCmd) {
    const tk = tokens(text);
    let best = null;
    for (let n = 1; n <= Math.min(2, tk.length - 1); n++) {
      const joined = tk.slice(0, n).join('');
      const d = Math.min(lev(joined, 'iris'), lev(joined, 'irish'));
      if (d <= 3 && (!best || d < best.d || (d === best.d && n > best.n))) best = { n, d };
    }
    const command = best ? tk.slice(best.n).join(' ') : tidy(text);
    if (!command) return null;
    // Accept a clear command, or exactly what the interim already showed after "Iris".
    if (explicitCommand(command) || (lastInterimCmd && tidy(lastInterimCmd) === command)) return command;
    return null;
  }

  // Real-account check 2026-12-20: people still say "Iris, ..." after tapping, and Chrome
  // writes the name as "rs" or similar ("rs play a song from this album" became a song
  // search). Drop a 1-2 word lead that sounds like "Iris" (edit distance <= 2), but only
  // when that turns a non-command into a clear command, so song titles are left alone.
  function stripWakeResidue(text) {
    if (!text || explicitCommand(text)) return text;
    const tk = tokens(text);
    for (let n = 1; n <= Math.min(2, tk.length - 1); n++) {
      const joined = tk.slice(0, n).join('');
      // "अरे प्ले तुम ही हो": the Hindi recognizer's "arre" was "Iris" too.
      if (Math.min(lev(joined, 'iris'), lev(joined, 'irish')) > 2 && joined !== 'are') continue;
      const rest = tk.slice(n).join(' ');
      if (explicitCommand(rest)) return rest;
    }
    return text;
  }

  // B3: every final is visible in the debug log (misses rate-limited, trimmed).
  function logMiss(text, near) {
    if (near) emit('iris:near-miss', { text });
    const now = Date.now();
    if (now - missLogAt < MISS_LOG_MS) { missSuppressed++; return; }
    const extra = missSuppressed ? ` (+${missSuppressed} more)` : '';
    missSuppressed = 0;
    missLogAt = now;
    dlog(`Heard "${String(text).slice(0, 60)}" — ${near ? 'almost the wake word' : 'no wake word'}, ignored${extra}`);
  }

  // ---------------------------------------------------------------- phases

  function awake() {
    return phase === 'listening' && Date.now() < windowUntil;
  }

  // Keep the command window open at least `ms` from now; back to idle when it lapses.
  function armWindow(ms) {
    windowUntil = Math.max(windowUntil, Date.now() + ms);
    clearTimeout(phaseTimer);
    phaseTimer = setTimeout(() => {
      if (phase === 'listening') {
        windowUntil = 0;
        // A bare wake word still open in the recognizer (music can hold an utterance open)
        // must not re-trigger later with whatever is heard next in that same utterance.
        // Nothing new was recognized for the whole window, so discarding it is safe.
        if (pending && !pending.cmd) {
          pending = null;
          wakeIdx = -1;
          if (enabled && recognition) { try { recognition.abort(); } catch (e) { /* ignore */ } }
        }
        setPhase('idle');
      }
    }, windowUntil - Date.now());
  }

  // The final text often no longer has the word that woke her, so note it at once.
  function logWake(text) {
    if (phase !== 'listening') dlog(`Woke on "${text.slice(-60)}"`);
  }

  function enterListening(extra) {
    windowUntil = 0;
    armWindow(WINDOW_MS);
    if (phase !== 'listening') {
      wokeAt = Date.now();
      setPhase('listening', extra);
      // UI-only side effect (wake cue). Never affects command handling.
      emit('akon:wake', extra);
    }
  }

  // Ask the recognizer to finalize what it has (stop() returns a final result for the
  // audio so far; onend then restarts recognition). Replaces the old manual Stop click.
  function closeUtterance() {
    clearTimeout(settleTimer);
    clearTimeout(capTimer);
    capTimer = null;
    if (!enabled || !pending || !pending.cmd || !recognition) return; // B4: never for a bare wake
    dlog('Closing the utterance (no pause detected)');
    const p = pending;
    try { recognition.stop(); } catch (e) { /* ignore */ }
    if (pending !== p) return; // the final text came at once
    // The on-device recognizer showed "pause" and then never sent a final (SEBAS, 2026-12-23):
    // run the words we have, on a new recognizer so that a late final can't run them twice.
    const wait = local ? FINAL_MS : FINAL_ONLINE_MS;
    if (phase === 'listening') armWindow(wait + 500);
    settleTimer = setTimeout(() => {
      if (!enabled || pending !== p) return;
      dlog('Chrome sent no final text; using what it showed');
      handleFinal([p.text], p.idx);
      replaceRecognizer();
      restartDelay = MIN_RESTART_MS;
      scheduleRestart();
    }, wait);
  }

  function handleResult(event) {
    touch();
    clearTimeout(deafTimer);
    deafTimer = null;
    localAborts = 0;
    noted.clear();
    recovering = false; // results flowing = the recognizer is truly back
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      if (res.isFinal) {
        const transcripts = [];
        for (let k = 0; k < res.length; k++) {
          transcripts.push(String(res[k].transcript || '').trim().toLowerCase());
        }
        handleFinal(transcripts, i);
      } else {
        handleInterim(String((res[0] && res[0].transcript) || '').trim().toLowerCase(), i);
      }
    }
  }

  // Notes when an utterance began. -> true when the online recognizer already ran its command
  function ranAlready(idx, open) {
    if (localUtt.idx !== idx) localUtt = { idx, at: Date.now() };
    localUtt.open = open;
    return localUtt.at < earCommandAt + 500;
  }

  function handleInterim(text, idx) {
    if (!text || !enabled || ranAlready(idx, true)) return;
    // Only a DIFFERENT utterance counts as the follow-up to a wake: "eris" waking the eye
    // must not turn the rest of that same sentence ("eris is a goddess") into a command.
    const followUp = awake() && idx !== wakeIdx;
    const r = interpret(text, followUp);
    if (r && r.wake) {
      if (wakeIdx !== idx) wakeFuzzy = false;
      wakeIdx = idx;
      const w = findWake(text);
      wakeFuzzy = wakeFuzzy || !!(w && w.kind !== 'exact');
      logWake(text);
      enterListening();
    } else if (!followUp) {
      return; // not addressed to Iris
    }
    const cmd = (r && r.command) || '';

    if (!pending || pending.idx !== idx) {
      pending = { idx, text, cmd, longest: text };
      clearTimeout(capTimer);
      capTimer = null;
    } else {
      pending.text = text;
      if (tokens(text).length > tokens(pending.longest).length) pending.longest = text;
      pending.cmd = cmd;
    }
    armWindow(SETTLE_MS + 1500); // a long command must not time out while it is being spoken

    emit('akon:hearing', { text: cmd });

    // B4: close early only once words follow the wake word. A bare "Iris" + pause used to
    // be force-stopped after 1.4 s, clipping the command the user was about to say.
    clearTimeout(settleTimer);
    if (cmd) {
      if (!capTimer) capTimer = setTimeout(closeUtterance, MAX_UTTERANCE_MS);
      settleTimer = setTimeout(closeUtterance, SETTLE_MS);
    }
  }

  function handleFinal(transcripts, idx) {
    if (ranAlready(idx, false)) return;
    let lastInterimCmd = '';
    let seenCmd = ''; // the command in the longest text seen while they spoke
    if (pending && pending.idx === idx) {
      lastInterimCmd = pending.cmd;
      // Real-account check 2026-12-21: "woh konsa gaana tha tum paas aaye" arrived as "tum
      // paas aaye". Log only: shows whether Chrome dropped words it had already heard.
      if (tokens(pending.longest).length >= tokens(transcripts[0]).length + 2) {
        dlog(`Chrome's final text is shorter than what it heard while you spoke: "${pending.longest}"`, 'warn');
      }
      seenCmd = afterWake(pending.longest) || '';
      pending = null;
      clearTimeout(settleTimer);
      clearTimeout(capTimer);
      capTimer = null;
    }
    if (!enabled) return;

    const awakeNow = awake() && idx !== wakeIdx; // see handleInterim: same utterance is not a follow-up
    let transcript;
    let command;
    let alternatives;

    // Use the most confident transcript that contains the wake word.
    let primaryIdx = -1;
    let r = null;
    for (let k = 0; k < transcripts.length; k++) {
      const rk = interpret(transcripts[k], awakeNow, true);
      if (rk && rk.wake) { primaryIdx = k; r = rk; break; }
    }

    if (primaryIdx !== -1) {
      transcript = transcripts[primaryIdx];
      command = r.command;
      alternatives = transcripts
        .filter((_, i) => i !== primaryIdx)
        .map((t) => afterWake(t) || t)
        .filter((t) => t && t !== command);
      // "i iris pause" while they spoke, "iris" in the final (real voice test, 2026-12-23).
      if (!command && clearCommand(seenCmd)) command = seenCmd;
      if (!command) {
        // Bare "Iris": listen for the command in the next utterance.
        enterListening();
        dlog(`Heard "${transcript}" -> listening for a command`);
        return;
      }
    } else if (idx === wakeIdx) {
      // B5: the interim had the wake word but the final dropped it. Recover the command
      // when it is unambiguous; otherwise the window stays open for a retry.
      wakeIdx = -1;
      transcript = transcripts[0];
      command = recoverDropped(transcript, lastInterimCmd);
      if (!command && !wakeFuzzy && clearCommand(transcript)) command = transcript; // "gana rupo"
      // Chrome's other readings may still have the command ("all / paul / pause").
      if (!command && !wakeFuzzy) command = transcripts.slice(1).find((t) => explicitCommand(t)) || null;
      if (!command) {
        dlog(`Heard "${transcripts.join(' / ')}" (wake word dropped in final) — ignored`, 'warn');
        emit('iris:near-miss', { text: transcript });
        // A FUZZY wake ("eris ...") that the final turned down was never really "Iris":
        // close the window so the next sentence is not taken as a command.
        // Nor was a long sentence without a command: someone is talking.
        if (wakeFuzzy || tokens(transcript).length >= 5) cancelListening();
        return;
      }
      dlog(`Heard "${transcript}" (wake word dropped in final) -> recovered "${command}"`);
      alternatives = [];
    } else if (awakeNow) {
      // Follow-up utterance after a bare "Iris" (or a tap on Start listening).
      transcript = transcripts[0];
      command = stripWakeResidue(tidy(transcript));
      alternatives = transcripts.slice(1).map((t) => stripWakeResidue(tidy(t))).filter((t) => t && t !== command);
    } else {
      const near = interpret(transcripts[0], false);
      logMiss(transcripts[0], !!(near && near.near));
      return;
    }
    if (idx === wakeIdx) wakeIdx = -1;
    if (!command) return;

    runCommand(command, transcript, alternatives);
  }

  function dispatchCommand(command, transcript, alternatives) {
    commandAt = Date.now();
    const earHeard = earCommandAt === commandAt || (earUtt && earUtt.at >= localUtt.at - 500);
    earOwed = ear && !earHeard ? { command, until: commandAt + EAR_LATE_MS } : null;
    windowUntil = 0;
    clearTimeout(phaseTimer);

    if (window.AkonDebug) {
      window.AkonDebug.log(`Heard "${transcript}" -> command "${command}"` + (alternatives.length ? ` (alts: ${alternatives.join(' / ')})` : ''));
    }

    // UI-only side effect (history strip / searching skeleton).
    emit('akon:heard', { command, transcript });

    const seq = ++cmdSeq;
    setPhase('thinking', { command });

    let result;
    try {
      result = onCommandCallback ? onCommandCallback(command, transcript, alternatives) : null;
    } catch (err) {
      dlog(`Command "${command}" failed: ${err.message}`, 'error');
    }

    // When the command has been carried out, show the responding phase, then go back to
    // waiting for "Iris" — the mic never stopped, so the next command needs no click.
    Promise.resolve(result)
      .catch(() => {})
      .then(() => {
        if (seq !== cmdSeq || phase !== 'thinking') return; // superseded by a newer wake/command
        setPhase('speaking');
        clearTimeout(phaseTimer);
        phaseTimer = setTimeout(() => {
          if (phase === 'speaking') setPhase('idle');
        }, RESPOND_MS);
      });
  }

  // ---------------------------------------------------------------- public

  // quiet = an automatic recovery attempt: don't claim "idle" until audio actually flows.
  function startRecognizer(quiet) {
    if (!recognition) return false;
    enabled = true;
    blocked = false;
    recovering = !!quiet;
    everStarted = false;
    restartDelay = 0;
    clearTimeout(restartTimer);
    clearTimeout(recoverTimer);
    touch();
    const begin = () => {
      try {
        startSession();
      } catch (e) {
        // Already started is fine. Anything else (or a half-closed session): retry shortly.
        if (!(e && e.name === 'InvalidStateError' && running)) scheduleRestart();
      }
    };
    const ask = openMic();
    if (ask) ask.then((ok) => { if (ok && enabled) begin(); });
    else begin();
    startWatchdog();
    if (!quiet) setPhase('idle');
    return true;
  }

  function start() {
    captureFails = 0;
    return startRecognizer(false);
  }

  // Manual mute. abort() (not stop()) so half-heard speech is discarded, not executed.
  function stop() {
    enabled = false;
    recovering = false;
    clearTimers();
    clearTimeout(recoverTimer);
    stopWatchdog();
    stopEar();
    clearHeld();
    closeMic(); // muted means the browser's microphone light goes off
    windowUntil = 0;
    pending = null;
    wakeIdx = -1;
    if (recognition) {
      try { recognition.abort(); } catch (e) { /* ignore */ }
    }
    setPhase('off', { reason: 'muted' });
  }

  // B8: tap-to-talk. Ensures the mic is running (a tap is a valid gesture), opens the
  // command window, and takes the next sentence as the command with no wake word.
  function listenNow() {
    if (!recognition) return false;
    if (!enabled) start();
    windowUntil = 0;
    enterListening({ reason: 'manual' });
    dlog('Listening (tap) — say the command');
    return true;
  }

  function cancelListening() {
    clearHeld();
    windowUntil = 0;
    clearTimeout(phaseTimer);
    clearTimeout(settleTimer);
    clearTimeout(capTimer);
    capTimer = null;
    pending = null;
    wakeIdx = -1;
    if (phase === 'listening') { dlog('Listening cancelled'); setPhase('idle', { reason: 'cancelled' }); }
  }

  return {
    init,
    start,
    stop,
    listenNow,
    cancelListening,
    localSpeech,
    downloadSpeech,
    getPhase: () => phase,
    isLocal: () => local,
    isEnabled: () => enabled && !recovering,
    isBlocked: () => blocked
  };
})();
