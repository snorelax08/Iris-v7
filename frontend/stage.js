/**
 * Iris "Wide awake" (v7): the page around the eye. UI layer only.
 *
 * Rules (same as polish.js):
 *  - Only LISTENS to akon:* events, AkonDebug lines and existing DOM text. It talks back to
 *    the app through two events, `iris:listen` (start/cancel tap-to-talk) and `iris:select`
 *    {index} (a tapped "Did you mean" option), handled by tiny listeners in app.js. The
 *    player buttons call the same SpotifyController functions as voice and the keyboard.
 *  - Every feature is isolated, wrapped in try/catch and checks its flag in flags.js.
 *  - No microphone access. The only request it makes is POST /auth/logout; it also reads the
 *    colours of the album cover that is already on the page.
 *
 * How the words work: iris.js writes #phaseCaption and #heardText, this file writes #dockTitle.
 * Those three are for screen readers. headline() picks which of them people see as the one
 * small line and the one big line, and fit() sizes the big one to the space beside the eye.
 */
(() => {
  const body = document.body;
  const $ = (id) => document.getElementById(id);
  const F = () => window.IRIS_FLAGS || {};
  const flag = (k, d = true) => (Object.prototype.hasOwnProperty.call(F(), k) ? !!F()[k] : d);
  const warn = (where, err) => { try { console.warn('[Iris stage]', where, err); } catch (e) { /* ignore */ } };
  const on = (name, fn) => window.addEventListener(name, (e) => { try { fn((e && e.detail) || {}); } catch (err) { warn(name, err); } });
  const emit = (name, detail) => { try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* ignore */ } };
  const ctl = () => (typeof SpotifyController !== 'undefined' ? SpotifyController : null);
  const call = (fn, ...args) => {
    const c = ctl();
    if (!c || typeof c[fn] !== 'function') return Promise.resolve();
    return Promise.resolve().then(() => c[fn](...args)).catch((err) => warn(fn, err));
  };
  const feature = (name, fn) => { try { fn(); } catch (err) { warn(name, err); } };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (ms) => {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const Eye = window.IrisEye || { state: {}, goal: {}, start: () => false, resize() {}, paint() {}, cut: async (ready, swap) => { await ready; swap(); } };

  const S = {
    phase: 'off', reason: 'login', signedIn: false, playing: false,
    trackKey: null,   // what Spotify is playing
    song: null,       // what the page shows: changes while the eye is shut
    asked: '',        // the last command, for the "You said" line
    asking: false,    // three options on screen
    answer: false,    // Iris said something other than "playing X"
    matched: false    // a song was picked and is about to start
  };

  // ------------------------------------------------------------ flags -> body classes
  feature('flags', () => {
    body.classList.toggle('ambient-on', flag('ambient'));
    body.classList.toggle('no-drawer', !flag('diagnostics'));
  });

  // ------------------------------------------------------------ the eye: 3D, or iris.js's 2D one
  feature('eye3d', () => {
    // Before iris.js loads: while eye-3d is set its canvas is hidden, so it never bakes or draws.
    if (!flag('eye3d') || !Eye.start($('eyeGl'), () => body.classList.remove('eye-3d'))) return;
    body.classList.add('eye-3d');
  });

  // ------------------------------------------------------------ colours from the album cover (flag: tint)
  const REST = { bg: '#1a2126', outer: '#7d95a3', inner: '#c3d1d8', hi: '#f2f8fb', ink: '#eef2f4', accent: '#dfe7ea' };
  const seen = new Map(); // cover url -> promise of its palette
  function coverPalette(url) {
    if (!url || !flag('tint') || !window.IrisPalette) return Promise.resolve(REST);
    if (seen.has(url)) return seen.get(url);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onerror = () => resolve(REST);
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = c.height = 64;
          const g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(img, 0, 0, 64, 64);
          resolve(window.IrisPalette.fromPixels(g.getImageData(0, 0, 64, 64).data));
        } catch (err) { resolve(REST); } // pixel reads blocked: keep the resting colours
      };
      img.src = url;
    });
    if (seen.size > 40) seen.clear();
    seen.set(url, p);
    return p;
  }
  function paint(palette, seed) {
    const root = document.documentElement.style;
    root.setProperty('--bg', palette.bg);
    root.setProperty('--ink', palette.ink);
    root.setProperty('--accent', palette.accent);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = palette.bg;
    Eye.paint(palette, seed);
  }
  paint(REST);

  // ------------------------------------------------------------ the two lines people read
  // "Kesariya (From "Brahmastra")" -> the name big, the rest small. "(I Can't Get No) X" stays whole.
  function splitTitle(name) {
    const m = String(name).match(/^(.*?[^\s([-])\s*(?:([([].+[)\]])|\s-\s(.+))$/);
    return m ? { main: m[1], rest: m[2] || m[3] } : { main: String(name), rest: '' };
  }
  // The resolver's message often starts with the caption: "I couldn't find that song. Try saying ...".
  const plain = (t) => t.replace(/\u2019/g, "'").trim();
  const beyond = (cap) => {
    const msg = $('matchHint').textContent;
    return plain(msg).startsWith(plain(cap)) ? msg.trim().slice(cap.trim().length).replace(/^[.\s]+/, '') : '';
  };
  const isLive = () => S.phase === 'listening' || S.phase === 'thinking';

  function headline() {
    const cap = $('phaseCaption').textContent;
    const heard = $('heardText').textContent.replace(/^\u201c|\u201d$/g, '');
    const said = S.asked ? `You said \u201c${S.asked}\u201d` : '';
    if (!S.signedIn) return { big: cap };
    if (S.phase === 'listening') {
      return heard ? { small: cap, big: heard } : { big: cap, rest: 'Say a song. Tap the eye to cancel.' };
    }
    if (S.phase === 'thinking') return heard ? { small: cap, big: heard } : { big: cap };
    if (S.asking) return { small: said, big: 'Which one?', rest: 'Say \u201cIris, option two\u201d, or tap one.' };
    if (S.phase === 'speaking' && S.answer) return { small: said, big: cap, rest: beyond(cap) };
    if (S.matched) return null; // the song is about to start: leave the words that asked for it
    if (S.song) return { small: S.phase === 'speaking' && said ? said : cap, big: S.song.main, rest: S.song.rest, long: S.song.main.length > 26 };
    return { big: cap, rest: S.phase === 'idle' ? 'Try \u201cIris, play Believer\u201d or \u201cIris, kesariya bajao\u201d. Or just tap the eye.' : '' };
  }

  let long = false;
  let queued = false;
  // Several events and text changes land together; draw once after all of them.
  function render() {
    if (queued) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; try { draw(); } catch (err) { warn('render', err); } });
  }
  function draw() {
    const h = headline();
    if (h) {
      $('said').textContent = h.small || '';
      $('suffix').textContent = h.rest || '';
      long = !!h.long || (h.big.length > 26 && !isLive());
      setBig(h.big);
      const hint = $('matchHint');
      // "Playing Believer by ..." and a question that is already the big line would say it twice.
      const text = hint.textContent;
      hint.hidden = !text || plain(text).startsWith(plain(h.big)) || S.asking || (!!S.song && text.startsWith(`Playing ${S.song.name}`));
    }
    body.classList.toggle('busy', isLive());
    body.classList.toggle('asking', S.asking && !isLive());
    $('choices').hidden = isLive();
    Eye.state.mode = isLive() ? S.phase : S.asking ? 'choosing' : 'idle';
    Eye.state.hasSong = !!S.song;
    Eye.state.playing = S.playing;
    Eye.state.shut = S.phase === 'off' && S.signedIn && S.reason !== 'login';
    const song = S.song ? `${S.song.name}, ${S.song.artist}` : '';
    $('ambientText').textContent = isLive() && h ? h.big : S.asking || S.answer ? $('phaseCaption').textContent : song;
    layout();
  }

  let bigText = '';
  function setBig(text) {
    if (text === bigText) return;
    const el = $('big');
    const words = text.split(/\s+/).filter(Boolean);
    const old = bigText.split(/\s+/).filter(Boolean);
    bigText = text;
    // While you speak, only the new words arrive; a new line of words comes in as a whole.
    let same = 0;
    while (same < words.length && same < old.length && words[same] === old[same]) same++;
    if (same < old.length && !isLive()) same = 0;
    const spans = [...el.children];
    el.textContent = '';
    words.forEach((w, i) => {
      if (i) el.append(' ');
      let s = i < same ? spans[i] : null;
      if (!s) {
        s = document.createElement('span');
        s.className = 'w';
        s.textContent = w;
        if (!reduceMotion() && s.animate) {
          if (isLive()) s.animate([{ transform: 'scale(.7)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.16,.84,.3,1)' });
          else s.animate([{ transform: 'translateY(46px) scaleY(1.25)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 620, delay: Math.min((i - same) * 45, 400), easing: 'cubic-bezier(.16,.84,.3,1)', fill: 'backwards' });
        }
      }
      el.append(s);
    });
  }

  // ------------------------------------------------------------ layout: where the eye sits, how big the words get
  function layout() {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const phone = W < 760; // same width as the media query in stage.css
    const g = Eye.goal;
    if (body.classList.contains('ambient')) {
      g.R = Math.max(W, H) * (phone ? 0.4 : 0.36);
      g.x = W / 2;
      g.y = H * 0.48;
    } else if (phone) {
      g.R = Math.min(W * 0.43, H * 0.235) * (long || S.asking ? 0.8 : 1);
      g.x = W * 0.6;
      g.y = g.R * 0.98 + 40;
    } else {
      // A long name gets more room: the eye steps aside.
      g.R = Math.min(H * 0.47, W * 0.285) * (long ? 0.84 : 1);
      g.x = W * (long ? 0.82 : 0.735);
      g.y = H * 0.475;
    }
    const e = $('stage').style;
    const size = g.R * (body.classList.contains('eye-3d') ? 1.9 : 2.16); // the 2D eye has a black margin
    e.left = `${g.x}px`;
    e.top = `${g.y}px`;
    e.width = e.height = `${size}px`;
    const col = $('col');
    const side = col.offsetLeft;
    col.style.width = `${phone ? W - side * 2 : Math.max(330, Math.min(g.x - g.R * 1.03 - side, 900))}px`;
    fit(phone ? g.y + g.R * 0.92 : Math.min(92, H * 0.14));
    Eye.resize();
  }
  // Short names stretch wide, long names condense and take more lines.
  // Every try below makes the browser lay the words out again. Measured 2026-12-22: that took a
  // quarter of the page's time while someone spoke, so results arrived late. Hence: no work when
  // nothing changed, fewer tries while you speak, and no line balancing while measuring.
  let fitted = '';
  function fit(top) {
    const el = $('big');
    const col = $('col');
    const box = col.clientWidth;
    if (!el.textContent || !box) return;
    const others = col.offsetHeight - el.offsetHeight;
    const foot = window.innerHeight - col.getBoundingClientRect().bottom;
    const maxH = Math.max(44, window.innerHeight - top - others - foot);
    const cap = Math.min(window.innerWidth < 760 ? 120 : 250, maxH * 0.98);
    const live = isLive();
    const key = [el.textContent, box, Math.round(maxH), Math.round(cap), live].join('|');
    if (key === fitted) return;
    fitted = key;
    el.style.textWrap = 'wrap';
    let best = [0, 28, 75];
    for (const wide of live ? [100, 75] : [125, 112, 100, 88, 75]) {
      el.style.fontStretch = `${wide}%`;
      let lo = 26;
      let hi = Math.max(27, cap);
      for (let i = 0; i < (live ? 6 : 8); i++) {
        const m = (lo + hi) / 2;
        el.style.fontSize = `${m}px`;
        if (el.scrollWidth <= box + 1 && el.offsetHeight <= maxH) lo = m; else hi = m;
      }
      const score = lo * Math.pow(wide, live ? 0.3 : 0.62);
      if (score > best[0]) best = [score, lo, wide];
    }
    el.style.fontSize = `${best[1]}px`;
    el.style.fontStretch = `${best[2]}%`;
    el.style.textWrap = '';
  }
  feature('layout', () => {
    window.addEventListener('resize', layout);
    // Notes, options and the player change the space that is left for the words.
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => requestAnimationFrame(layout));
      [...$('col').children].forEach((el) => { if (el.id !== 'big' && !el.classList.contains('sr-only')) ro.observe(el); });
    }
    if (document.fonts) {
      Promise.all([125, 75].map((w) => document.fonts.load(`700 ${w}% 80px "Anek Latin"`))).then(() => { fitted = ''; layout(); }).catch(() => {});
    }
  });
  feature('words', () => {
    const mo = new MutationObserver(render);
    ['phaseCaption', 'heardText', 'matchHint'].forEach((id) => mo.observe($(id), { childList: true, characterData: true, subtree: true }));
  });

  // ------------------------------------------------------------ notes under the words
  // One quiet line; the most important message wins (premium > auth > autoplay > mic > ...).
  const notes = {};
  function renderNote() {
    const el = $('stageNote');
    if (!el) return;
    let best = null;
    Object.keys(notes).forEach((k) => { if (!best || notes[k].prio > best.prio) best = notes[k]; });
    el.textContent = best ? best.text : '';
    el.dataset.kind = best ? best.kind || '' : '';
  }
  function setNote(key, text, kind, prio, ms) {
    if (!text) delete notes[key];
    else {
      notes[key] = { text, kind, prio: prio || 0 };
      if (ms) setTimeout(() => { if (notes[key] && notes[key].text === text) { delete notes[key]; renderNote(); } }, ms);
    }
    renderNote();
  }

  // ------------------------------------------------------------ signed in / out
  feature('signedIn', () => {
    const app = $('app');
    if (!app) return;
    const sync = () => {
      S.signedIn = !app.classList.contains('hidden');
      body.classList.toggle('signed-in', S.signedIn);
      firstRunTick();
      connectingNote();
      render();
    };
    new MutationObserver(sync).observe(app, { attributes: true, attributeFilter: ['class'] });
    sync();
  });
  feature('logout', () => {
    const btn = $('logoutBtn');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await Promise.race([call('pause'), wait(800)]); // the music belongs to the account that is leaving
      try {
        const res = await fetch('/auth/logout', { method: 'POST' });
        if (!res.ok) throw new Error(`/auth/logout returned ${res.status}`);
        window.location.assign('/');
      } catch (err) {
        warn('logout', err);
        btn.disabled = false;
        if (window.showToast) window.showToast('Could not log out. Try again.', 'error', 4500);
      }
    });
  });
  // The icon buttons show no words, so hovering tells you what they do.
  feature('tooltips', () => {
    document.querySelectorAll('.icon-btn').forEach((b) => {
      const sync = () => { b.title = b.textContent.trim(); };
      new MutationObserver(sync).observe(b, { childList: true, characterData: true, subtree: true });
      sync();
    });
  });

  // "Connecting player..." until app.js reports the SDK device ready.
  function connectingNote() {
    const st = $('listeningStatus');
    const ready = st && /ready/i.test(st.textContent);
    setNote('player', S.signedIn && !ready ? 'Connecting the Spotify player…' : '', '', 1);
  }
  feature('connecting', () => {
    const st = $('listeningStatus');
    if (st) new MutationObserver(connectingNote).observe(st, { childList: true, characterData: true, subtree: true });
  });

  // ------------------------------------------------------------ mic pill
  const PILL = {
    ready: 'Ready', listening: 'Listening', muted: 'Muted', blocked: 'Blocked', 'no-mic': 'No mic', starting: 'Starting'
  };
  function pillState() {
    if (S.phase === 'listening') return 'listening';
    if (S.phase === 'off') {
      if (S.reason === 'muted') return 'muted';
      if (S.reason === 'blocked') return 'blocked';
      if (S.reason === 'no-mic') return 'no-mic';
      return 'starting';
    }
    return 'ready';
  }
  function renderPill() {
    const pill = $('micPill');
    if (!pill) return;
    const st = pillState();
    pill.dataset.state = st;
    const label = $('micPillLabel');
    if (label) label.textContent = PILL[st];
    const retry = $('micRetry');
    if (retry) retry.classList.toggle('hidden', !(st === 'blocked' || st === 'no-mic'));
    // Blocked: iris.js's caption already says how to fix it; the pill offers Retry.
    if (st === 'no-mic') setNote('mic', 'No microphone found. Plug one in or choose it in your system settings. Iris keeps checking.', 'warn', 6);
    else setNote('mic', '');
  }
  feature('micRetry', () => {
    const retry = $('micRetry');
    if (!retry) return;
    retry.addEventListener('click', () => {
      try { if (typeof VoiceControl !== 'undefined') VoiceControl.start(); } catch (err) { warn('retry', err); }
    });
  });

  on('akon:phase', (d) => {
    S.phase = d.phase || 'idle';
    if (S.phase === 'off' && d.reason) S.reason = d.reason;
    if (S.phase === 'idle' || S.phase === 'off') S.answer = false;
    renderPill();
    render();
    if (S.phase !== 'off') firstRunMark('mic');
    if (S.phase === 'listening') setNote('near', '');
  });

  // ------------------------------------------------------------ tap the eye = talk
  feature('eyeTap', () => {
    const eye = $('stage');
    if (!eye) return;
    const talk = () => { if (S.signedIn) emit('iris:listen', { source: 'eye' }); };
    eye.addEventListener('click', (e) => {
      talk();
      if (e.detail > 0) eye.blur(); // after a mouse/touch tap, Space goes back to play/pause
    });
    eye.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.code !== 'Space') return;
      e.preventDefault();
      e.stopPropagation(); // Space here means "talk", not polish.js's play/pause
      talk();
    });
    const label = () => eye.setAttribute('aria-label', S.phase === 'listening' ? 'Stop listening' : 'Talk to Iris');
    on('akon:phase', label);
  });

  // ------------------------------------------------------------ near-miss line (B3)
  on('iris:near-miss', ({ text }) => {
    if (!flag('nearMiss') || !text || S.phase === 'off') return;
    const t = String(text).slice(0, 48);
    setNote('near', `Almost heard: “${t}”. Start with “Iris”.`, 'near', 2, 4000);
  });

  // ------------------------------------------------------------ server waking (B11, app.js)
  on('iris:server', ({ state }) => {
    const n = $('serverNote');
    if (!n) return;
    if (state === 'down') n.textContent = 'Could not reach the server. Reload the page to try again.';
    n.classList.toggle('hidden', state !== 'waking' && state !== 'down');
  });

  // ------------------------------------------------------------ AkonDebug tap (read-only)
  // Premium / auth errors and the volume level only exist as log lines today.
  let volFromLog = null;
  feature('logTap', () => {
    const D = window.AkonDebug;
    if (!D || D.__staged) return;
    const orig = D.log;
    D.log = function (msg) {
      const r = orig.apply(this, arguments);
      try {
        const m = String(msg);
        let v;
        if (/SDK account error/.test(m)) setNote('premium', 'Spotify Premium is required to play music here.', 'error', 9);
        else if (/SDK auth error/.test(m)) setNote('auth', 'Spotify sign-in expired. Reload the page to reconnect.', 'error', 8);
        else if ((v = m.match(/^Volume set to (\d+)%/))) { volFromLog = Number(v[1]); syncVol(); }
      } catch (e) { /* ignore */ }
      return r;
    };
    D.__staged = true;
  });

  // ------------------------------------------------------------ Spotify sign-in failed (app.js)
  on('iris:login-failed', ({ cancelled }) => setNote('login', cancelled
    ? 'Spotify sign-in was cancelled.'
    : 'Spotify sign-in didn’t finish. Please try Connect Spotify again.', 'error', 8));

  // ------------------------------------------------------------ autoplay blocked
  on('akon:autoplay-blocked', () => {
    setNote('autoplay', 'Tap anywhere to allow sound.', 'warn', 7);
    const clear = () => {
      setNote('autoplay', '');
      window.removeEventListener('pointerdown', clear, true);
      window.removeEventListener('keydown', clear, true);
    };
    window.addEventListener('pointerdown', clear, true);
    window.addEventListener('keydown', clear, true);
  });

  // ------------------------------------------------------------ the song and its controls
  const prog = { pos: 0, dur: 0, at: 0, dragging: false };
  let songs = 0;

  function largestImage(images) {
    if (!images || !images.length) return null;
    return images.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0].url;
  }
  const fill = (input) => input.style.setProperty('--p', `${(100 * input.value) / (input.max || 1)}%`);

  function renderProgress() {
    if (prog.dragging) return;
    const pos = S.playing ? Math.min(prog.dur, prog.pos + (performance.now() - prog.at)) : prog.pos;
    const seek = $('dockSeek');
    seek.max = String(Math.max(1000, prog.dur));
    seek.value = String(pos);
    seek.setAttribute('aria-valuetext', `${fmt(pos)} of ${fmt(prog.dur)}`);
    fill(seek);
    $('dockElapsed').textContent = fmt(pos);
    $('dockTotal').textContent = fmt(prog.dur);
  }
  // Counts on by itself between state events; each event snaps it to the truth.
  setInterval(() => { if (S.playing && !document.hidden) renderProgress(); }, 250);

  function showSong(track, art) {
    const name = track.name || '';
    S.song = Object.assign({ name, artist: (track.artists || []).map((a) => a.name).join(', ') }, splitTitle(name));
    S.matched = false;
    $('dockArtist').textContent = S.song.artist;
    $('dockAlbum').textContent = (track.album && track.album.name) || '';
    const id = /^spotify:track:([A-Za-z0-9]+)$/.exec(track.uri || '');
    $('spotifyLink').href = id ? `https://open.spotify.com/track/${id[1]}` : 'https://open.spotify.com/';
    if (!art) paint(REST);
  }
  // Every song has its own iris: the same song always gets the same one.
  const seedOf = (track) => 1 + [...`${track.name}${track.uri}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 97, 7);

  // A blink is the cut between two songs.
  function changeSong(track, art) {
    const id = ++songs;
    const colours = coverPalette(art);
    const big = $('big');
    if (isLive() || S.matched) { // your words lift away to make room for the answer
      if (!reduceMotion() && big.animate) big.animate([{ transform: 'none' }, { transform: 'translateY(-60px) scale(.4)', opacity: 0.2 }], { duration: 170, easing: 'cubic-bezier(.6,0,.8,.4)' });
    }
    let painted = false;
    const apply = (p) => { if (id === songs && !painted) { painted = true; paint(p, seedOf(track)); } };
    let ready = null;
    const quick = Promise.race([colours.then((p) => { ready = p; }), wait(600)]); // a slow cover never holds the song back
    Eye.cut(quick, () => {
      if (id !== songs) return; // playback ended while the eye was shut
      showSong(track, art);
      body.classList.add('has-track');
      if (ready) apply(ready);
      render();
      Eye.look = $('big');
      setTimeout(() => { if (id === songs) Eye.look = null; }, 1400);
    }).then(() => colours).then(apply).catch((err) => warn('song', err));
  }

  on('akon:state', (st) => {
    const track = st.track_window && st.track_window.current_track;
    S.playing = !!track && !st.paused;
    const key = track ? track.uri || track.name : null;
    $('dockTitle').textContent = track ? track.name : 'Nothing playing';
    if (key !== S.trackKey) {
      S.trackKey = key;
      if (track) changeSong(track, largestImage(track.album && track.album.images));
      else { songs++; S.song = null; body.classList.remove('has-track'); paint(REST); }
    } else S.matched = false; // the same song again
    const play = $('dockPlay');
    play.classList.toggle('is-playing', S.playing);
    play.setAttribute('aria-label', S.playing ? 'Pause' : 'Play');
    const shuffle = $('dockShuffle');
    shuffle.setAttribute('aria-pressed', String(!!st.shuffle));
    shuffle.title = st.shuffle ? 'Shuffle is on' : 'Shuffle is off';
    prog.pos = Number(st.position) || 0;
    prog.dur = Number(st.duration) || 0;
    prog.at = performance.now();
    renderProgress();
    render();
    if (track && !volInit) initVol();
  });

  feature('transport', () => {
    const bind = (id, fn) => {
      const b = $(id);
      b.addEventListener('click', (e) => {
        fn(b);
        if (e.detail > 0) b.blur(); // keep Space/arrow shortcuts working after a mouse click
      });
    };
    bind('dockPlay', () => call(S.playing ? 'pause' : 'resume'));
    bind('dockNext', () => { Eye.look = 'right'; setTimeout(() => { if (Eye.look === 'right') Eye.look = null; }, 700); call('nextTrack'); });
    bind('dockPrev', () => { Eye.look = 'left'; setTimeout(() => { if (Eye.look === 'left') Eye.look = null; }, 700); call('previousTrack'); });
    bind('dockShuffle', async (b) => {
      if (b.getAttribute('aria-busy') === 'true') return;
      b.setAttribute('aria-busy', 'true');
      // The button itself only changes when Spotify's own state says so (akon:state above).
      const r = await call('control', 'shuffle', b.getAttribute('aria-pressed') !== 'true');
      b.removeAttribute('aria-busy');
      if ((!r || !r.ok || r.verified === false) && window.showToast) window.showToast('Spotify did not change shuffle. Try again.', 'warn');
    });
    bind('dockVolBtn', (b) => {
      const open = $('dock').classList.toggle('vol-open');
      b.setAttribute('aria-expanded', String(open));
    });
  });

  // Drag to move through the song. The time follows the drag; Spotify is asked once, on release.
  feature('seek', () => {
    const input = $('dockSeek');
    input.addEventListener('input', () => {
      prog.dragging = true;
      $('dockElapsed').textContent = fmt(input.value);
      input.setAttribute('aria-valuetext', `${fmt(input.value)} of ${fmt(prog.dur)}`);
      fill(input);
    });
    input.addEventListener('change', () => {
      prog.dragging = false;
      prog.pos = Number(input.value);
      prog.at = performance.now();
      call('seek', prog.pos);
    });
    input.addEventListener('pointerup', () => setTimeout(() => input.blur(), 0)); // give the arrow keys back to skip
  });

  // Volume slider: reads the real level once, follows "Volume set to N%" log lines, and
  // writes through SpotifyController.setVolume (the same call as "Iris, volume 40").
  let volInit = false;
  let volDragging = false;
  let volTimer = null;
  function syncVol() {
    const input = $('dockVol');
    if (input && !volDragging && volFromLog !== null) { input.value = String(volFromLog); fill(input); }
  }
  function initVol() {
    const c = ctl();
    if (!c || typeof c.getVolume !== 'function') return;
    volInit = true;
    Promise.resolve(c.getVolume()).then((v) => {
      if (typeof v === 'number' && volFromLog === null) { volFromLog = v; syncVol(); }
    }).catch(() => {});
  }
  feature('volume', () => {
    const input = $('dockVol');
    if (!input) return;
    input.addEventListener('pointerdown', () => { volDragging = true; });
    window.addEventListener('pointerup', () => { volDragging = false; });
    fill(input);
    input.addEventListener('input', () => {
      fill(input);
      clearTimeout(volTimer);
      volTimer = setTimeout(() => {
        try { if (window.IrisDuck) window.IrisDuck.cancel('volume slider'); } catch (e) { /* ignore */ }
        call('setVolume', Number(input.value));
      }, 150);
    });
  });

  // ------------------------------------------------------------ what was asked, what was found
  let matchTimer = null;
  on('akon:heard', ({ command }) => {
    S.asked = command || '';
    S.answer = false;
    S.matched = false;
    hideChoices();
  });
  on('akon:match', (m) => {
    S.answer = false;
    S.matched = true;
    clearTimeout(matchTimer);
    matchTimer = setTimeout(() => { S.matched = false; render(); }, 5000); // it never started
    if (m.art) coverPalette(m.art); // have the colours ready before the song starts
    render();
  });

  // ------------------------------------------------------------ did you mean (flag: didYouMean)
  const WORDS = ['one', 'two', 'three'];
  let choiceTimer = null;
  let glance = null;
  function hideChoices() {
    const box = $('choices');
    clearTimeout(choiceTimer);
    clearInterval(glance);
    if (S.asking) Eye.look = null;
    S.asking = false;
    box.classList.add('hidden');
    box.textContent = '';
    body.classList.remove('has-choices');
    render();
  }
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  function option(o, i, asking) {
    const by = (o.artists || []).join(', ');
    const b = el('button', 'choice');
    b.type = 'button';
    b.dataset.index = String(i);
    b.setAttribute('aria-label', `Play ${o.name} by ${by} (option ${WORDS[i]})`);
    if (!asking) b.textContent = `${o.name}, ${by}`;
    else {
      const img = el('img', 'choice-art');
      img.alt = '';
      if (o.art) img.src = o.art;
      img.addEventListener('error', () => img.removeAttribute('src'));
      b.append(el('span', 'choice-num', String(i + 1)), img, el('span', 'choice-title', o.name || ''), el('span', 'choice-artist', by));
    }
    b.addEventListener('click', () => {
      hideChoices();
      emit('iris:select', { index: i });
      if (S.phase !== 'off') firstRunDone();
    });
    return b;
  }
  on('akon:resolved', ({ action, options }) => {
    S.answer = action !== 'play';
    if (S.answer) S.matched = false;
    hideChoices();
    if (!flag('didYouMean')) return;
    const asking = action === 'choose';
    const items = (Array.isArray(options) ? options : []).slice(0, WORDS.length).map((o, i) => ({ o, i }))
      .filter((x) => x.o && (asking || (action === 'play' && x.i > 0)));
    if (!items.length) return;
    const box = $('choices');
    box.classList.toggle('others', !asking);
    if (!asking) box.append(el('span', 'others-label', 'Not it?'));
    const buttons = items.map(({ o, i }) => option(o, i, asking));
    box.append(...buttons);
    if (asking) {
      const none = el('button', 'choice-none', 'None of these');
      none.type = 'button';
      none.addEventListener('click', hideChoices);
      box.append(none);
      S.asking = true;
      // Iris looks at each option in turn until you point at one.
      const mark = (n) => { buttons.forEach((b, j) => b.classList.toggle('on', j === n)); Eye.look = buttons[n]; };
      buttons.forEach((b, j) => ['pointerenter', 'focus'].forEach((t) => b.addEventListener(t, () => { clearInterval(glance); mark(j); })));
      let n = 0;
      mark(0);
      if (!reduceMotion()) glance = setInterval(() => mark(++n % buttons.length), 1100);
    }
    box.classList.remove('hidden');
    body.classList.add('has-choices');
    render();
    choiceTimer = setTimeout(() => {
      hideChoices();
      // The hint under the options ("Say option two") would reappear once they can't be picked.
      const hint = $('matchHint');
      if (hint) hint.classList.add('hidden');
    }, 60000); // app.js forgets the options after 60 s too
  });

  // ------------------------------------------------------------ first run (flag: firstRun)
  const FR_KEY = 'iris.firstRunDone';
  let frActive = false;
  const frDone = () => { try { return window.localStorage.getItem(FR_KEY) === '1'; } catch (e) { return false; } };
  feature('firstRun', () => {
    if (!flag('firstRun') || frDone()) return;
    const el = $('firstRun');
    if (!el) return;
    frActive = true;
    el.classList.remove('hidden');
    firstRunTick();
  });
  function firstRunMark(step) {
    if (!frActive) return;
    const li = document.querySelector(`#firstRun [data-step="${step}"]`);
    if (li) li.classList.add('done');
  }
  function firstRunTick() { if (S.signedIn) firstRunMark('connect'); }
  function firstRunDone() {
    if (!frActive) return;
    frActive = false;
    ['connect', 'mic', 'wake'].forEach((s) => { const li = document.querySelector(`#firstRun [data-step="${s}"]`); if (li) li.classList.add('done'); });
    try { window.localStorage.setItem(FR_KEY, '1'); } catch (e) { /* ignore */ }
    const el = $('firstRun');
    if (!el) return;
    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.classList.add('hidden'), reduceMotion() ? 0 : 650);
    }, 900);
  }
  on('akon:wake', () => firstRunMark('wake'));
  on('akon:match', () => firstRunDone());
  let heardSinceWake = false;
  on('akon:heard', () => { heardSinceWake = true; });
  on('akon:phase', ({ phase }) => { if (phase === 'speaking' && heardSinceWake) { heardSinceWake = false; firstRunDone(); } });

  // ------------------------------------------------------------ ambient mode (flag: ambient)
  let wakeLock = null;
  let cursorTimer = null;
  async function lockScreen() {
    try {
      if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch (e) { wakeLock = null; }
  }
  function unlockScreen() {
    try { if (wakeLock) wakeLock.release(); } catch (e) { /* ignore */ }
    wakeLock = null;
  }
  function cursorWake() {
    body.classList.remove('cursor-idle');
    clearTimeout(cursorTimer);
    if (body.classList.contains('ambient')) cursorTimer = setTimeout(() => body.classList.add('cursor-idle'), 3000);
  }
  function setAmbient(onOff) {
    body.classList.toggle('ambient', onOff);
    const btn = $('ambientBtn');
    if (onOff) { lockScreen(); cursorWake(); } else { unlockScreen(); clearTimeout(cursorTimer); body.classList.remove('cursor-idle'); }
    render();
    layout();
  }
  feature('ambient', () => {
    if (!flag('ambient')) return;
    const btn = $('ambientBtn');
    if (!btn) return;
    btn.addEventListener('click', (e) => { e.stopPropagation(); setAmbient(true); });
    // Any tap exits (and does nothing else); Esc exits.
    document.addEventListener('click', (e) => {
      if (!body.classList.contains('ambient')) return;
      e.preventDefault();
      e.stopPropagation();
      setAmbient(false);
    }, true);
    document.addEventListener('mousemove', () => { if (body.classList.contains('ambient')) cursorWake(); }, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) unlockScreen();
      else if (body.classList.contains('ambient')) lockScreen();
    });
  });

  // ------------------------------------------------------------ diagnostics drawer (flag: diagnostics)
  function setDrawer(open) {
    const d = $('diag');
    const btn = $('diagBtn');
    if (!d) return;
    d.classList.toggle('open', open);
    if (btn) btn.setAttribute('aria-expanded', String(open));
    try {
      if (open) { const c = $('diagClose'); if (c) c.focus({ preventScroll: true }); } else if (btn && d.contains(document.activeElement)) btn.focus({ preventScroll: true });
    } catch (e) { /* ignore */ }
  }
  feature('drawer', () => {
    if (!flag('diagnostics')) return;
    const btn = $('diagBtn');
    const close = $('diagClose');
    if (btn) btn.addEventListener('click', () => setDrawer(!$('diag').classList.contains('open')));
    if (close) close.addEventListener('click', () => setDrawer(false));
  });

  // Offered only where Chrome has it and it isn't installed yet.
  feature('localSpeech', () => {
    if (typeof VoiceControl === 'undefined') return;
    const btn = $('localSpeechBtn');
    const note = $('localSpeechNote');
    VoiceControl.localSpeech().then((status) => {
      if (status === 'downloadable' || status === 'downloading') $('localSpeech').classList.remove('hidden');
    });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Downloading…';
      const done = await VoiceControl.downloadSpeech();
      if (done) btn.remove();
      btn.disabled = false;
      btn.textContent = 'Try again';
      note.textContent = done ? 'Done. Iris now also recognises your voice on this computer.' : 'The download didn’t work. Iris keeps using online recognition.';
    });
  });

  document.addEventListener('keydown', (e) => {
    try {
      if (e.key !== 'Escape') return;
      if (body.classList.contains('ambient')) setAmbient(false);
      else if ($('diag') && $('diag').classList.contains('open')) setDrawer(false);
    } catch (err) { warn('esc', err); }
  });

  renderPill();
  renderNote();
  render();
})();
