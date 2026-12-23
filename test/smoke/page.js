// Smoke scenarios for the "Wide awake" page (v7): the eye, the big words, colours, and the
// player buttons that voice does not cover (drag to seek, shuffle, log out).
module.exports = async function page(browser, h) {
  const { newPage, check, sleep, text, visible, calls, say, bodyHas, waitFor, shot, eyeLight, light } = h;
  const open = async (opts) => {
    const s = await newPage(browser, opts);
    await waitFor(async () => (await text(s.page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(s.page, 'phase-idle'));
    await s.page.mouse.click(5, 5);
    return s;
  };
  const play = async (p) => { await say(p, 'iris play believer'); return waitFor(async () => (await text(p, '#big')) === 'Believer', 6000); };
  const css = (p, name) => p.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
  const toast = (p, re) => waitFor(() => p.$$eval('.toast', (t, src) => t.some((x) => new RegExp(src).test(x.textContent)), re.source));
  const LONG = 'Our Lawyer Made Us Change the Name of This Song So We Wouldn’t Get Sued';
  // Puts a song straight into the fake player, as Spotify would report it.
  const putOn = (p, name) => p.evaluate((n) => {
    window.__catalog['spotify:track:long1'] = { name: n, artists: ['Fall Out Boy'], art: null };
    window.__player._play('spotify:track:long1');
  }, name);

  const scenarios = [
    // ---- words, colours, eye
    async () => {
      const { page: p, ctx, state } = await open();
      check(await bodyHas(p, 'eye-3d'), 'page: the 3D eye runs');
      const gl = await p.$eval('#eyeGl', (c) => { const r = c.getBoundingClientRect(); return [r.width, r.height, window.innerWidth, window.innerHeight]; });
      check(gl[0] === gl[2] && gl[1] === gl[3], `page: the 3D eye covers the page (${gl})`);
      check((await text(p, '#big')) === 'Say “Iris”', 'page: "Say Iris" is the big line before the first song');
      const rest = await css(p, '--bg');
      await say(p, 'iris play believer', { step: 200, noFinal: true });
      check(await waitFor(async () => (await text(p, '#big')) === 'play believer'), `page: your words are the big line while you speak ("${await text(p, '#big')}")`);
      check(await play(p), `page: the song name is the big line ("${await text(p, '#big')}")`);
      check((await text(p, '#dockTitle')) === 'Believer' && (await text(p, '#dockArtist')) === 'Imagine Dragons', 'page: title and artist for screen readers');
      check(await waitFor(async () => (await css(p, '--bg')) !== rest), `page: the page takes the cover's colours (${rest} -> ${await css(p, '--bg')})`);
      check((await p.getAttribute('#spotifyLink', 'href')) === 'https://open.spotify.com/track/believer', 'page: links to the song on Spotify');
      check(!(await visible(p, '#matchHint')), 'page: "Playing Believer" is not said twice');
      check(await waitFor(async () => (await eyeLight(p)) > 15, 6000), 'page: the eye is open while music plays');
      await p.click('#micBtn');
      check(await waitFor(async () => (await eyeLight(p)) < 8, 8000), `page: microphone off shuts the eye (${(await eyeLight(p)).toFixed(1)})`);
      check((await p.getAttribute('#micBtn', 'title')) === 'Turn on microphone', 'page: icon tooltip follows the state');
      check(state.errors.length === 0, `page: no errors ${state.errors.join(' | ')}`);
      await ctx.close();
    },
    // ---- on-device speech: offered, downloaded once, then used
    async () => {
      const init = [`(() => { let have = 'downloadable'; const R = window.SpeechRecognition;
        R.available = async () => have; R.install = async () => { have = 'available'; return true; };
        window.SpeechRecognitionPhrase = class { constructor(p) { this.phrase = p; } }; })()`];
      const { page: p, ctx, state } = await open({ init });
      await p.click('#diagBtn');
      check(await waitFor(() => visible(p, '#localSpeechBtn')), 'page: the help drawer offers on-device speech');
      await p.click('#localSpeechBtn');
      check(await waitFor(async () => /^Done/.test(await text(p, '#localSpeechNote'))) && !(await visible(p, '#localSpeechBtn')), 'page: says when the download is done');
      await p.click('#diagClose');
      await sleep(600);
      check(await p.evaluate(() => { const r = window.__speech.recs; return r[r.length - 1].processLocally === true && r[r.length - 1].running; }), 'page: Iris now listens on this device');
      check(await play(p), 'page: a command still works on this device');
      check(state.errors.length === 0, `page: no errors ${state.errors.join(' | ')}`);
      await ctx.close();
      const plain = await open();
      await plain.page.click('#diagBtn');
      await sleep(400);
      check(!(await visible(plain.page, '#localSpeech')), 'page: nothing is offered where Chrome lacks it');
      await plain.ctx.close();
    },
    // ---- long names fit
    async () => {
      for (const [w, hgt] of [[1440, 900], [1024, 640], [390, 844], [360, 640], [844, 390]]) {
        const { page: p, ctx } = await open({ viewport: { width: w, height: hgt } });
        await putOn(p, LONG);
        await waitFor(async () => (await text(p, '#big')) === LONG, 6000);
        await sleep(900);
        const m = await p.evaluate(() => {
          const r = (id) => document.getElementById(id).getBoundingClientRect();
          const b = r('big');
          const d = r('dock');
          return { top: b.top, right: b.right, over: document.getElementById('big').scrollWidth - document.getElementById('big').clientWidth, gap: d.top - b.bottom, bottom: d.bottom, bar: document.querySelector('.wordmark').getBoundingClientRect().bottom, logo: r('spotifyLink').right, w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth };
        });
        check(m.over <= 1 && m.right <= m.w && m.logo <= m.w - 8 && m.top >= m.bar - 4 && m.gap >= 0 && m.bottom <= m.h && m.sw <= m.w, `page: a 71-letter name fits at ${w}x${hgt} (${JSON.stringify(m, (k, v) => (typeof v === 'number' ? Math.round(v) : v))})`);
        await shot(p, `long-${w}x${hgt}`);
        await ctx.close();
      }
    },
    async () => {
      const { page: p, ctx } = await open();
      await putOn(p, 'Tujhe Dekha To (From "Dilwale Dulhania Le Jayenge")');
      check(await waitFor(async () => (await text(p, '#big')) === 'Tujhe Dekha To') && /^\(From "Dilwale/.test(await text(p, '#suffix')), 'page: "(From ...)" is small, the name is big');
      check(/From "Dilwale/.test(await text(p, '#dockTitle')), 'page: screen readers get the full name');
      await ctx.close();
    },
    // ---- seek, shuffle
    async () => {
      const { page: p, ctx, state } = await open();
      await play(p);
      await sleep(300);
      const bar = await p.$eval('#dockSeek', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; });
      await p.mouse.move(bar.x + bar.w * 0.2, bar.y);
      await p.mouse.down();
      await p.mouse.move(bar.x + bar.w * 0.5, bar.y, { steps: 4 });
      const during = (await calls(p)).filter((c) => c.startsWith('seek:')).length;
      check(/^1:4\d$/.test(await text(p, '#dockElapsed')), `page: the time follows the drag (${await text(p, '#dockElapsed')})`);
      await p.mouse.up();
      const seeks = (await calls(p)).filter((c) => c.startsWith('seek:'));
      check(during === 0 && seeks.length === 1 && Math.abs(Number(seeks[0].slice(5)) - 107500) < 4000, `page: letting go moves the song once (${seeks})`);
      await sleep(100);
      const n = (await calls(p)).length;
      await p.keyboard.press('ArrowRight');
      check((await calls(p)).slice(n).includes('nextTrack'), 'page: arrow keys still skip after dragging');

      const pressed = () => p.getAttribute('#dockShuffle', 'aria-pressed');
      await p.click('#dockShuffle');
      check(await waitFor(async () => (await pressed()) === 'true'), 'page: shuffle button turns on when Spotify confirms');
      await waitFor(async () => !(await p.getAttribute('#dockShuffle', 'aria-busy')));
      await p.click('#dockShuffle');
      check(await waitFor(async () => (await pressed()) === 'false'), 'page: and off again');
      await waitFor(async () => !(await p.getAttribute('#dockShuffle', 'aria-busy')));
      await say(p, 'iris shuffle on');
      check(await waitFor(async () => (await pressed()) === 'true'), 'page: "Iris, shuffle on" lights the same button');
      await p.evaluate(() => { window.__stuck = true; });
      await p.click('#dockShuffle');
      await waitFor(async () => !(await p.getAttribute('#dockShuffle', 'aria-busy')), 8000);
      check((await pressed()) === 'true' && await toast(p, /did not change shuffle/), 'page: if Spotify ignores it, the button stays honest and says so');
      check(state.errors.length === 0, `page: player, no errors ${state.errors.join(' | ')}`);
      await ctx.close();
    },
    // ---- log out
    async () => {
      const { page: p, ctx, state } = await open();
      await play(p);
      const again = p.waitForEvent('framenavigated');
      await p.click('#logoutBtn');
      await again;
      check(state.logouts === 1, 'page: log out ends the session and reloads');
      await ctx.close();
      const bad = await open({ logoutFails: true });
      await bad.page.click('#logoutBtn');
      check(await toast(bad.page, /Could not log out/) && !(await bad.page.isDisabled('#logoutBtn')), 'page: a failed log out says so and can be tried again');
      await bad.ctx.close();
    },
    // ---- choosing
    async () => {
      const { page: p, ctx } = await open();
      await play(p);
      await say(p, 'iris play stronger');
      check(await waitFor(async () => (await text(p, '#big')) === 'Which one?'), 'page: "Which one?" is the big line');
      check(!(await visible(p, '#dock')) && await visible(p, '#choices'), 'page: the options take the place of the player');
      await p.click('.choice-none');
      check(await waitFor(async () => (await text(p, '#big')) === 'Believer' && await visible(p, '#dock')), 'page: "None of these" goes back to the song');
      await ctx.close();
    },
    async () => {
      const { page: p, ctx } = await open();
      await say(p, 'iris play qwxzz');
      check(await waitFor(async () => /find that song$/.test(await text(p, '#big')) && /^Try saying/.test(await text(p, '#suffix'))) && !(await visible(p, '#matchHint')), `page: "couldn't find" is said once, with what to try (${await text(p, '#suffix')})`);
      await ctx.close();
    },
    // ---- full-screen eye
    async () => {
      const { page: p, ctx } = await open();
      await play(p);
      await p.click('#ambientBtn');
      check(await waitFor(() => visible(p, '#ambientText')) && (await text(p, '#ambientText')) === 'Believer, Imagine Dragons', 'page: the full-screen eye still names the song');
      await say(p, 'iris play stronger', { step: 200, noFinal: true });
      check(await waitFor(async () => /play str/.test(await text(p, '#ambientText'))), 'page: and shows your words while you speak');
      await ctx.close();
    },
    // ---- sizing the words must not slow the page down while you speak
    async () => {
      const { page: p, ctx } = await open({ viewport: { width: 1440, height: 900 } });
      const cdp = await ctx.newCDPSession(p);
      await cdp.send('Performance.enable');
      const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount').value;
      const before = await layouts();
      await say(p, 'iris play tum hi ho by arijit singh', { step: 150, noFinal: true });
      const n = (await layouts()) - before;
      check(n < 250, `page: few layouts while you speak eight words (${n})`);
      await ctx.close();
    },
    // ---- the 2D eye takes over
    async () => {
      const { page: p, ctx, state } = await open({ init: ["localStorage.setItem('iris.flags', '{\"eye3d\":false}')"] });
      const c = await p.$eval('#irisCanvas', (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; });
      check(!(await bodyHas(p, 'eye-3d')) && Math.abs(c[0] - c[1]) < 1 && c[0] >= 500, `page: flag eye3d off gives the 2D eye (${c.map(Math.round)})`);
      check(await waitFor(async () => (await eyeLight(p)) > 8, 8000), 'page: the 2D eye is drawn');
      const corner = await p.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.left + 6, y: r.bottom - 14 }; });
      check((await light(p, corner)) > 15, 'page: no black square around the 2D eye');
      check(await play(p), 'page: the page works the same with it');
      await shot(p, 'eye-2d');
      check(state.errors.length === 0, `page: 2D, no errors ${state.errors.join(' | ')}`);
      await ctx.close();
    },
    async () => {
      const { page: p, ctx, state } = await open();
      await p.evaluate(() => document.getElementById('eyeGl').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
      check(await waitFor(async () => !(await bodyHas(p, 'eye-3d'))) && await waitFor(async () => (await eyeLight(p)) > 8, 8000), 'page: losing the graphics card switches to the 2D eye');
      check(state.errors.length === 0, `page: context lost, no errors ${state.errors.join(' | ')}`);
      await ctx.close();
    }
  ];
  // Three at a time: the 3D eye is drawn by the processor here and slows down when shared.
  const queue = scenarios.slice();
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) await queue.shift()(); }));
};
