/* Plays every clip into the real voice.js and writes down what came out. Run by run.js. */
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const post = (body) => fetch('/result', { method: 'POST', body: JSON.stringify(body) });
  try {
    await ac.resume();
    const info = { ua: navigator.userAgent, query: location.search, available: {} };
    if (Native && Native.available) {
      for (const l of ['en-IN', 'en-US', 'hi-IN']) {
        info.available[l] = await Native.available({ langs: [l], processLocally: true }).catch((e) => e.name);
      }
    }
    if (Q.get('local') && info.available[Q.get('lang') || 'en-IN'] !== 'available') {
      // Chrome only downloads a language after a real click on the page.
      const b = document.createElement('button');
      b.textContent = 'Click here to download the speech language for this test';
      b.style.cssText = 'font-size:32px;padding:40px';
      document.body.prepend(b);
      await new Promise((r) => { b.onclick = r; });
      b.textContent = 'Downloading... this window closes by itself';
      info.installed = await Native.install({ langs: [Q.get('lang') || 'en-IN'], processLocally: true }).catch((e) => String(e));
      b.remove();
    }

    const clips = await (await fetch('/clips.json')).json();
    if (Q.get('order') === 'reverse') clips.reverse(); // tells a hard voice from a tired recognizer
    const load = async (f) => ac.decodeAudioData(await (await fetch('/clips/' + encodeURIComponent(f))).arrayBuffer());
    for (const c of clips) c.buf = await load(c.file);
    const rms = (b) => { // of the loud half, so pauses inside a clip do not count
      const d = b.getChannelData(0); const w = 1024; const p = [];
      for (let i = 0; i + w < d.length; i += w) { let s = 0; for (let j = 0; j < w; j++) s += d[i + j] ** 2; p.push(s / w); }
      p.sort((a, z) => z - a);
      const top = p.slice(0, Math.ceil(p.length / 2));
      return Math.sqrt(top.reduce((a, z) => a + z, 0) / top.length);
    };

    // Made-up music: chords, a beat and (if there is one) a singer clip. Not a real song.
    const len = ac.sampleRate * 8;
    const music = ac.createBuffer(1, len, ac.sampleRate);
    const m = music.getChannelData(0);
    const singer = clips.find((c) => c.kind === 'singer');
    const sd = singer ? singer.buf.getChannelData(0) : null;
    const chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 330]];
    for (let i = 0; i < len; i++) {
      const t = i / ac.sampleRate; const beat = t % 0.5;
      for (const f of chords[Math.floor(t / 2)]) m[i] += 0.08 * (2 * ((t * f) % 1) - 1);
      m[i] += 0.5 * Math.sin(2 * Math.PI * 60 * beat) * Math.exp(-beat * 18);
      if (t % 1 >= 0.5) m[i] += 0.2 * (Math.random() * 2 - 1) * Math.exp(-beat * 25);
      if (sd) m[i] += 0.8 * (sd[i % sd.length] || 0);
    }
    const musicRms = rms(music);
    const VOICE = 0.1; // every clip is played at -20 dB
    const musicGain = ac.createGain();
    musicGain.gain.value = 0;
    const src = ac.createBufferSource();
    src.buffer = music; src.loop = true;
    src.connect(duckGain).connect(musicGain).connect(micOut);
    src.start();

    let got = null;
    VoiceControl.init((command, transcript, alts) => { if (got) got.commands.push({ command, alts, ms: Math.round(performance.now() - got.at) }); });
    window.addEventListener('akon:wake', () => { if (got && got.wakeMs === null) got.wakeMs = Math.round(performance.now() - got.at); });
    VoiceControl.start();
    // extra=hi-IN,en-US: more online recognizers on the same sound. Nothing acts on their words.
    for (const lang of (Q.get('extra') || '').split(',').filter(Boolean)) {
      (function listen() {
        const r = new Native();
        r.lang = lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 4;
        spy(r, `extra ${lang}`);
        r.onend = () => setTimeout(listen, 300);
        r.start(micOut.stream.getAudioTracks()[0].clone());
      })();
    }
    await wait(1500);

    const rows = [];
    // How far the music is below the voice in the microphone. null = no music.
    // The user's log of 2026-12-23 had 17 to 23 dB with echo cancelling on.
    const levels = (Q.get('music') || 'none,20,5').split(',');
    for (const level of levels) {
      const playing = level !== 'none';
      musicGain.gain.value = playing ? (VOICE / musicRms) * Math.pow(10, -Number(level) / 20) : 0;
      window.dispatchEvent(new CustomEvent('akon:state', { detail: { paused: !playing, track_window: { current_track: { uri: 'bench' } } } }));
      await wait(4000);
      for (const c of clips.filter((x) => x.kind !== 'singer')) {
        if (Q.get('fresh')) { VoiceControl.stop(); await wait(300); VoiceControl.start(); await wait(2500); }
        const s = ac.createBufferSource(); const g = ac.createGain();
        s.buffer = c.buf; g.gain.value = VOICE / rms(c.buf);
        s.connect(g).connect(micOut);
        const from = lines.length;
        got = { at: performance.now(), wakeMs: null, commands: [] };
        s.start();
        await wait(c.buf.duration * 1000 + 4500);
        rows.push({ at: Math.round(got.at - t0), music: level, voice: c.voice, kind: c.kind, text: c.text, want: c.want, clipMs: Math.round(c.buf.duration * 1000), wakeMs: got.wakeMs, commands: got.commands, log: lines.slice(from).filter((l) => !l.raw || l.final).map((l) => l.m) });
        got = null;
        VoiceControl.cancelListening(); // one clip must not answer for the next
        await wait(800);
      }
    }
    await post({ info, rows, log: lines });
  } catch (e) {
    await post({ error: String((e && e.stack) || e), log: lines });
  }
})();
