// Smoke scenarios: the contract Behaviors from the v6 brief, driven through the real UI.
module.exports = async function scenarios(browser, h) {
  const { newPage, check, sleep, text, visible, calls, say, bodyHas, waitFor, shot } = h;
  const has = async (page, sel) => !!(await page.$(sel));

  // ---------------------------------------------------------------- signed out
  {
    const { page, ctx, state } = await newPage(browser, { loggedIn: false });
    await sleep(400);
    check(await visible(page, '#loginBtn'), 'signed-out: Connect Spotify visible');
    check(!(await visible(page, '#app')), 'signed-out: #app hidden');
    check((await text(page, '#phaseCaption')) === 'Connect Spotify to begin', 'signed-out: caption');
    await shot(page, 'desktop-signed-out');
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    await shot(page, 'mobile-signed-out');
    const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check(noScroll, 'signed-out mobile: no horizontal scroll');
    check(state.errors.length === 0, `signed-out: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- server waking (B11)
  {
    const { page, ctx, state } = await newPage(browser, { loggedIn: true, statusFailures: 2 });
    if (await has(page, '#serverNote')) {
      const shown = await waitFor(() => visible(page, '#serverNote'), 2500);
      check(shown, 'cold start: "Waking the server" note shows while /auth/status fails');
      await shot(page, 'desktop-server-waking');
      const up = await waitFor(() => visible(page, '#app'), 12000);
      check(up, 'cold start: app appears once /auth/status recovers');
      check(!(await visible(page, '#serverNote')), 'cold start: note hidden after recovery');
    }
    check(state.errors.length === 0, `cold start: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- main flows (desktop)
  for (const vp of [{ width: 1440, height: 900, tag: 'desktop' }, { width: 390, height: 844, tag: 'mobile' }]) {
    const { page, ctx, state } = await newPage(browser, { viewport: vp });
    const T = vp.tag;
    check(await waitFor(() => visible(page, '#app')), `${T}: app visible when logged in`);
    check(await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready'), `${T}: player ready`);
    check(await waitFor(() => bodyHas(page, 'phase-idle')), `${T}: idle phase after mic start`);
    await sleep(1600); // let the iris texture finish revealing before the screenshot
    await shot(page, `${T}-idle`);

    // first gesture unlocks audio
    await page.mouse.click(5, vp.height - 5);
    check((await calls(page)).includes('activateElement'), `${T}: first gesture calls activateElement`);

    // "Iris iris" must not search for a song
    await say(page, 'iris iris');
    await sleep(300);
    check(state.resolves.length === 0, `${T}: "iris iris" does not search (resolves=${JSON.stringify(state.resolves)})`);
    check(await bodyHas(page, 'phase-listening'), `${T}: "iris iris" -> listening`);
    await shot(page, `${T}-listening`);
    await say(page, 'play believer');
    check(await waitFor(() => state.resolves.includes('believer')), `${T}: follow-up "play believer" resolves`);
    check(await waitFor(async () => /Believer/.test(await text(page, '#nowPlaying'))), `${T}: now playing Believer`);
    if (await has(page, '#dock')) {
      check(await waitFor(() => bodyHas(page, 'has-track')), `${T}: dock shows once a track exists`);
      check(await waitFor(async () => (await text(page, '#dockTitle')) === 'Believer'), `${T}: dock title`);
    }
    if (await has(page, '#choices')) {
      check(await waitFor(() => visible(page, '#choices')), `${T}: "Did you mean" cards for runners-up`);
    }
    await sleep(500);
    await shot(page, `${T}-playing`);

    // option two (voice)
    await say(page, 'iris option two');
    check(await waitFor(async () => /Believer - Live/.test(await text(page, '#nowPlaying'))), `${T}: "option two" plays the runner-up`);

    // pause / resume / next / previous / volume
    await say(page, 'iris pause');
    check(await waitFor(async () => (await calls(page)).includes('pause')), `${T}: "Iris pause" pauses`);
    check(await waitFor(async () => (await text(page, '#playbackStatus')) === 'Paused'), `${T}: playback status Paused`);
    await sleep(300);
    await shot(page, `${T}-paused`);
    await say(page, 'iris resume');
    check(await waitFor(async () => (await calls(page)).includes('resume')), `${T}: "Iris resume" resumes`);
    await say(page, 'iris next');
    check(await waitFor(async () => (await calls(page)).includes('nextTrack')), `${T}: "Iris next"`);
    await say(page, 'iris previous');
    check(await waitFor(async () => (await calls(page)).includes('previousTrack')), `${T}: "Iris previous"`);
    await say(page, 'iris volume up');
    check(await waitFor(async () => (await calls(page)).some((c) => c.startsWith('setVolume:'))), `${T}: "Iris volume up" sets volume`);
    check(await waitFor(() => page.$$eval('.toast', (t) => t.some((x) => /Volume/.test(x.textContent)))), `${T}: volume toast`);

    // choose (did you mean) + tap a card
    await say(page, 'iris play stronger');
    check(await waitFor(() => state.resolves.includes('stronger')), `${T}: "play stronger" resolves`);
    check(await waitFor(async () => /Did you mean/.test((await text(page, '#matchHint')) || '')), `${T}: choose hint shown`);
    if (await has(page, '#choices')) {
      check(await waitFor(async () => (await page.$$('#choices .choice')).length === 3), `${T}: three choice cards`);
      await sleep(300);
      await shot(page, `${T}-choose`);
      await page.click('#choices .choice:nth-child(2)');
      check(await waitFor(async () => /Kelly Clarkson/.test(await text(page, '#nowPlaying'))), `${T}: tapping card 2 plays option two`);
    }

    // not found / search failed
    await say(page, 'iris play qwxzz');
    check(await waitFor(async () => /couldn/i.test(await text(page, '#phaseCaption'))), `${T}: not-found caption`);
    await sleep(200);
    await shot(page, `${T}-not-found`);
    await say(page, 'iris play fail now');
    check(await waitFor(async () => /Search failed/i.test(await text(page, '#phaseCaption'))), `${T}: search-failed caption`);

    // keyboard: Space toggles, arrows skip (focus on body)
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const before = (await calls(page)).length;
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    const after = (await calls(page)).slice(before);
    check(after.some((c) => c === 'pause' || c === 'resume') && after.includes('nextTrack') && after.includes('previousTrack'), `${T}: keyboard Space/arrows (${after.join(',')})`);

    // Start listening (button, L key, eye tap)
    if (await has(page, '#listenBtn')) {
      await page.click('#listenBtn');
      check(await waitFor(() => bodyHas(page, 'phase-listening')), `${T}: Start listening -> listening`);
      check(/Listening/.test(await text(page, '#listenBtn')), `${T}: listen button flips label`);
      const n = state.resolves.length;
      await say(page, 'play iris');
      check(await waitFor(() => state.resolves.length > n && state.resolves[state.resolves.length - 1] === 'iris'), `${T}: tap-to-talk "play iris" -> song Iris`);
      await waitFor(() => bodyHas(page, 'phase-idle'), 4000);
      await page.evaluate(() => document.activeElement && document.activeElement.blur());
      await page.keyboard.press('l');
      check(await waitFor(() => bodyHas(page, 'phase-listening')), `${T}: "L" key starts listening`);
      await page.keyboard.press('l');
      check(await waitFor(() => bodyHas(page, 'phase-idle')), `${T}: "L" again cancels`);
      await page.click('#stage');
      check(await waitFor(() => bodyHas(page, 'phase-listening')), `${T}: tapping the eye starts listening`);
      await page.click('#stage');
      await waitFor(() => bodyHas(page, 'phase-idle'));
    }

    // dock transport calls the same SpotifyController functions
    if (await has(page, '#dockPlay') && (await visible(page, '#dockPlay'))) {
      const b2 = (await calls(page)).length;
      await page.click('#dockPlay');
      await page.click('#dockNext');
      await page.click('#dockPrev');
      const c2 = (await calls(page)).slice(b2);
      check(c2.some((c) => c === 'pause' || c === 'resume') && c2.includes('nextTrack') && c2.includes('previousTrack'), `${T}: dock transport (${c2.join(',')})`);
    }

    // mute toggle
    await page.click('#micBtn');
    check(await waitFor(async () => (await text(page, '#micBtn')) === 'Turn on microphone'), `${T}: mute -> "Turn on microphone"`);
    check((await text(page, '#phaseCaption')) === 'Microphone off', `${T}: muted caption`);
    if (await has(page, '#micPill')) check(/Muted/.test(await text(page, '#micPill')), `${T}: mic pill says Muted`);
    await shot(page, `${T}-muted`);
    await page.click('#micBtn');
    check(await waitFor(async () => (await text(page, '#micBtn')) === 'Mute microphone'), `${T}: unmute`);

    // autoplay blocked toast
    await page.evaluate(() => window.__player._fire('autoplay_failed'));
    check(await waitFor(() => page.$$eval('.toast', (t) => t.some((x) => /blocked sound/.test(x.textContent)))), `${T}: autoplay-blocked toast`);
    await sleep(200);
    await shot(page, `${T}-autoplay-blocked`);

    // debug panel
    if (await has(page, '#diagBtn')) await page.click('#diagBtn');
    await page.click('#debugToggle');
    check(await waitFor(() => visible(page, '#debugLog')), `${T}: debug panel opens`);
    check(await waitFor(async () => /Server auth\/device state/.test(await text(page, '#debugLog'))), `${T}: debug panel content`);
    await shot(page, `${T}-diagnostics`);
    await page.click('#debugToggle');
    check(await waitFor(async () => !(await visible(page, '#debugLog'))), `${T}: debug panel closes`);
    if (await has(page, '#diagClose')) {
      await page.keyboard.press('Escape');
      check(await waitFor(() => page.$eval('#diag', (d) => !d.classList.contains('open'))), `${T}: Esc closes the diagnostics drawer`);
    }

    // mic blocked / no mic
    await page.evaluate(() => window.__speech.error('not-allowed'));
    check(await waitFor(async () => /blocked/i.test(await text(page, '#phaseCaption'))), `${T}: mic blocked caption`);
    if (await has(page, '#micPill')) check(/Blocked/.test(await text(page, '#micPill')), `${T}: mic pill Blocked`);
    await sleep(200);
    await shot(page, `${T}-mic-blocked`);
    if (await has(page, '#micRetry')) {
      await page.click('#micRetry');
      check(await waitFor(() => bodyHas(page, 'phase-idle')), `${T}: Retry restarts the mic`);
    } else {
      await page.click('#micBtn');
    }
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.evaluate(() => window.__speech.error('audio-capture'));
    check(await waitFor(async () => /No microphone/i.test(await text(page, '#phaseCaption'))), `${T}: no-mic caption`);
    await shot(page, `${T}-no-mic`);
    const recovered = await waitFor(() => bodyHas(page, 'phase-idle'), 4000);
    const why = recovered ? '' : JSON.stringify(await page.evaluate(() => ({ cls: document.body.className, sp: window.__speech.log.slice(-8), dbg: window.AkonDebug.logs.slice(-6) })));
    check(recovered, `${T}: audio-capture recovers on its own ${why}`);

    // ambient mode
    if (await has(page, '#ambientBtn')) {
      await page.click('#ambientBtn');
      check(await bodyHas(page, 'ambient'), `${T}: ambient mode on`);
      check(await waitFor(async () => !(await visible(page, '#dock')), 1500), `${T}: ambient hides the dock`);
      await sleep(400);
      await shot(page, `${T}-ambient`);
      await page.keyboard.press('Escape');
      check(!(await bodyHas(page, 'ambient')), `${T}: Esc exits ambient`);
    }

    // layout sanity
    const layout = await page.evaluate(() => {
      const c = document.getElementById('irisCanvas').getBoundingClientRect();
      return { w: c.width, h: c.height, hscroll: document.documentElement.scrollWidth > window.innerWidth };
    });
    check(layout.w > 150 && Math.abs(layout.w - layout.h) < 1, `${T}: eye canvas square and sized (${Math.round(layout.w)}x${Math.round(layout.h)})`);
    check(!layout.hscroll, `${T}: no horizontal scroll`);
    if (T === 'desktop') check(layout.w >= 500, `${T}: eye fills the stage (>= 500px, got ${Math.round(layout.w)})`);

    const minFont = await page.evaluate(() => {
      let min = 99;
      let where = '';
      for (const el of document.querySelectorAll('body *')) {
        if (!el.offsetParent || !el.childNodes.length) continue;
        const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!hasText) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < min) { min = fs; where = el.id || el.className; }
      }
      return { min, where };
    });
    if (await has(page, '#dock')) check(minFont.min >= 13, `${T}: minimum visible text 13px (got ${minFont.min} on ${minFont.where})`);

    check(state.errors.length === 0, `${T}: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- 401 refresh (B9)
  {
    const { page, ctx, state } = await newPage(browser, {});
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.evaluate(() => { window.__api401Once = true; });
    await say(page, 'iris play believer');
    check(await waitFor(async () => /Believer/.test(await text(page, '#nowPlaying'))), '401: play still succeeds after one expired-token response');
    const api = await page.evaluate(() => window.__api.filter((a) => a.includes('/me/player/play')).length);
    check(api >= 2, `401: play retried after token refresh (${api} calls)`);
    check(state.errors.length === 0, `401: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- first run + duck
  {
    const { page, ctx, state } = await newPage(browser, { firstRunDone: false });
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    if (await has(page, '#firstRun')) {
      check(await visible(page, '#firstRun'), 'first run: chips visible on first visit');
      await shot(page, 'desktop-first-run');
      await say(page, 'iris play believer');
      await waitFor(async () => /Believer/.test(await text(page, '#nowPlaying')));
      check(await waitFor(async () => !(await visible(page, '#firstRun')), 4000), 'first run: chips disappear after the first successful command');
    }
    // duck (B7): music playing at 70 -> wake ducks to 25 -> command restores.
    await waitFor(async () => /Believer/.test(await text(page, '#nowPlaying')) || (await say(page, 'iris play believer')) && false, 3000);
    await page.evaluate(() => { window.__player.vol = 0.7; window.__player.calls.length = 0; });
    await say(page, 'iris', {});
    const ducked = await waitFor(async () => (await calls(page)).includes('setVolume:25'), 2000);
    const duckOn = await page.evaluate(() => (window.IRIS_FLAGS || {}).duck !== false && !!window.IrisDuck);
    if (duckOn) {
      check(ducked, 'duck: wake word ducks music to 25%');
      await say(page, 'pause');
      check(await waitFor(async () => (await calls(page)).includes('setVolume:70'), 3000), 'duck: volume restored to 70% after the command');
      await page.evaluate(() => { window.__player.vol = 0.7; window.__player.calls.length = 0; });
      await page.evaluate(() => window.__player.resume());
      await say(page, 'iris');
      await waitFor(async () => (await calls(page)).includes('setVolume:25'), 2000);
      await say(page, 'volume 40');
      await sleep(600);
      const cs = await calls(page);
      check(cs.includes('setVolume:40') && cs.lastIndexOf('setVolume:70') < cs.lastIndexOf('setVolume:40') && cs[cs.length - 1] !== 'setVolume:70', `duck: never restores over a volume command (${cs.join(',')})`);
      await page.evaluate(() => { window.__player.vol = 0.2; window.__player.calls.length = 0; });
      await say(page, 'iris');
      await sleep(500);
      check(!(await calls(page)).some((c) => c.startsWith('setVolume')), 'duck: no duck when volume already <= 25%');
      await page.click('#micBtn');
      await page.click('#micBtn');
    }
    check(state.errors.length === 0, `first run/duck: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- Premium required / connecting / near-miss notes
  {
    const { page, ctx, state } = await newPage(browser, {});
    await waitFor(() => visible(page, '#app'));
    if (await has(page, '#stageNote')) {
      const early = await text(page, '#stageNote');
      check(/Connecting/.test(early) || (await text(page, '#listeningStatus')) === 'Player ready', `notes: connecting-player note before ready ("${early}")`);
      await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
      check(await waitFor(async () => !/Connecting/.test(await text(page, '#stageNote'))), 'notes: connecting note clears when ready');
      await waitFor(() => bodyHas(page, 'phase-idle'));
      await say(page, 'eris plays something');
      check(await waitFor(async () => /Almost heard/.test(await text(page, '#stageNote'))), 'notes: near-miss shows "Almost heard"');
      await page.evaluate(() => window.__player._fire('account_error', { message: 'premium' }));
      check(await waitFor(async () => /Premium/.test(await text(page, '#stageNote'))), 'notes: Spotify Premium required');
      await shot(page, 'desktop-premium-required');
    }
    check(state.errors.length === 0, `notes: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- Phase 2: structured intents
  {
    const { page, ctx, state } = await newPage(browser);
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.mouse.click(5, 895);
    const api = () => page.evaluate(() => window.__api.slice());
    const playedContext = (uri) => api().then((a) => a.some((l) => /PUT \/me\/player\/play/.test(l))).then(async (ok) => ok && (await page.evaluate((u) => window.__player && window.__player.state && window.__player.state.track_window.current_track.uri === u, uri)));

    // Nothing played yet: a reference asks instead of searching.
    await say(page, 'iris play that again');
    check(await waitFor(async () => /Nothing has played yet/.test(await text(page, '#phaseCaption') || '') || /Nothing has played yet/.test(await text(page, '#matchHint') || '')), 'phase2: "play that again" with nothing played asks');
    check(state.resolves.length === 0, `phase2: reference is not searched (resolves=${JSON.stringify(state.resolves)})`);

    await say(page, 'iris play some coldplay');
    check(await waitFor(() => state.collections.some((c) => c.kind === 'artist' && c.query === 'coldplay')), 'phase2: "play some coldplay" asks /api/collection for the artist');
    check(await waitFor(() => playedContext('spotify:artist:coldplay')), 'phase2: artist plays as a context');

    await say(page, 'iris mujhe after hours album sunna hai');
    check(await waitFor(() => state.collections.some((c) => c.kind === 'album' && c.title === 'after hours')), 'phase2: Hinglish album request resolves the album');
    check(await waitFor(() => playedContext('spotify:album:afterhours')), 'phase2: album plays as a context');

    await say(page, 'iris play my workout playlist');
    check(await waitFor(() => state.collections.some((c) => c.kind === 'playlist' && c.owner === 'me')), 'phase2: "my workout playlist" looks in the user\'s playlists');
    check(await waitFor(() => playedContext('spotify:playlist:myworkout')), 'phase2: playlist plays as a context');

    await say(page, 'iris play believer');
    await waitFor(async () => /Believer/.test(await text(page, '#nowPlaying')));
    await say(page, 'iris restart');
    check(await waitFor(async () => (await calls(page)).includes('seek:0')), 'phase2: "restart" seeks to 0 via the SDK');
    await say(page, 'iris ye gaana dobara chalao');
    check(await waitFor(async () => (await calls(page)).filter((c) => c === 'seek:0').length >= 2), 'phase2: "ye gaana dobara chalao" restarts');

    const resolvesBefore = state.resolves.length;
    const playsBefore = (await api()).filter((l) => /\/me\/player\/play/.test(l)).length;
    await say(page, 'iris play that again');
    check(await waitFor(async () => (await api()).filter((l) => /\/me\/player\/play/.test(l)).length > playsBefore), 'phase2: "play that again" replays the current track');
    await say(page, 'iris uska naya gaana chalao');
    check(await waitFor(() => playedContext('spotify:artist:imaginedragons')), 'phase2: "uska naya gaana" plays the current artist');
    await say(page, 'iris play believer');
    await waitFor(() => playedContext('spotify:track:believer'));
    await say(page, 'iris play a song from this album');
    check(await waitFor(() => playedContext('spotify:album:believer')), 'phase2: "a song from this album" plays the current album');
    await say(page, 'iris woh movie wala gaana chalao');
    check(await waitFor(async () => /Which song do you mean/.test(await text(page, '#phaseCaption') || '') || /Which song do you mean/.test(await text(page, '#matchHint') || '')), 'phase2: vague request asks a question');
    await say(page, 'iris play more songs like this');
    await sleep(400);
    check(state.resolves.length === resolvesBefore + 1, `phase2: references never become song searches (new: ${JSON.stringify(state.resolves.slice(resolvesBefore))})`);
    check(state.errors.length === 0, `phase2: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- Phase 3: verified control
  {
    const { page, ctx, state } = await newPage(browser);
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.mouse.click(5, 895);
    const logs = () => page.evaluate(() => window.AkonDebug.logs.join('\n'));
    const logged = (re) => waitFor(async () => re.test(await logs()), 6000);
    const api = () => page.evaluate(() => window.__api.slice());
    const ps = () => page.evaluate(() => window.__player.state);
    const hint = async () => (await text(page, '#phaseCaption') || '') + ' ' + (await text(page, '#matchHint') || '');

    await say(page, 'iris play believer');
    check(await logged(/Verified: playing spotify:track:believer/), 'phase3: a track play is confirmed from player state');
    await say(page, 'iris shuffle on karo');
    check(await waitFor(async () => (await api()).some((l) => /PUT \/me\/player\/shuffle\?state=true&device_id=fake-device/.test(l))), 'phase3: "shuffle on karo" calls shuffle on this device');
    check(await logged(/Verified: shuffle/) && (await ps()).shuffle === true, 'phase3: shuffle on is verified');
    await say(page, 'iris repeat this song');
    check(await logged(/Verified: repeat/) && (await ps()).repeat_mode === 2, 'phase3: repeat track is verified');
    await say(page, 'iris repeat off');
    check(await waitFor(async () => (await ps()).repeat_mode === 0), 'phase3: repeat off');
    await say(page, 'iris next');
    check(await logged(/Verified: next/), 'phase3: next is verified by a track change');
    await say(page, 'iris pause');
    check(await logged(/Verified: pause/) && (await ps()).paused === true, 'phase3: pause is verified');
    await say(page, 'iris resume');
    check(await logged(/Verified: resume/), 'phase3: resume is verified');
    await say(page, 'iris volume 40');
    check(await logged(/Verified: volume/), 'phase3: volume is verified');

    // Spotify accepts but the player never changes: retry once, then tell the user.
    await page.evaluate(() => { window.__stuck = true; });
    const pausesBefore = (await calls(page)).filter((c) => c === 'pause').length;
    await say(page, 'iris pause');
    check(await waitFor(async () => /doesn.t show it/.test(await hint()), 8000), 'phase3: an unconfirmed pause tells the user');
    check((await calls(page)).filter((c) => c === 'pause').length === pausesBefore + 2, 'phase3: pause retried exactly once');
    const nextsBefore = (await calls(page)).filter((c) => c === 'nextTrack').length;
    await say(page, 'iris next');
    await logged(/Unverified: next/);
    check((await calls(page)).filter((c) => c === 'nextTrack').length === nextsBefore + 1, 'phase3: next is never retried (no double skip)');
    await page.evaluate(() => { window.__stuck = false; });
    check(state.errors.length === 0, `phase3: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- Phase 4: context + clarifying questions
  {
    const { page, ctx, state } = await newPage(browser);
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.mouse.click(5, 895);
    const hint = async () => (await text(page, '#phaseCaption') || '') + ' ' + (await text(page, '#matchHint') || '');
    const curUri = () => page.evaluate(() => window.__player && window.__player.state && window.__player.state.track_window.current_track.uri);

    // Iris asks, the user answers with just the song name: the answer keeps "Arijit".
    await say(page, 'iris play that song by arijit');
    check(await waitFor(async () => /Which Arijit song/.test(await hint())), 'phase4: "that song by Arijit" asks which one');
    check(state.resolves.length === 0, 'phase4: the question searches nothing');
    await say(page, 'iris kesariya');
    check(await waitFor(() => state.resolves.includes('kesariya arijit')), `phase4: the answer is searched with the artist (${JSON.stringify(state.resolves)})`);

    // A command after a question is still a command.
    await say(page, 'iris play that song by arijit');
    await waitFor(async () => /Which Arijit song/.test(await hint()));
    const n = state.resolves.length;
    await say(page, 'iris pause');
    check(await waitFor(async () => (await calls(page)).includes('pause')) && state.resolves.length === n, 'phase4: "pause" after a question pauses');

    // More by the artist playing now.
    await say(page, 'iris play believer');
    await waitFor(async () => (await curUri()) === 'spotify:track:believer');
    await say(page, 'iris now play more songs by that artist');
    check(await waitFor(async () => (await curUri()) === 'spotify:artist:imaginedragons'), 'phase4: "more songs by that artist" plays the current artist');

    // Previous crosses back over Iris's last play (Spotify's own previous can't leave
    // the new song's album). Voice and the dock button behave the same.
    await say(page, 'iris play believer');
    await waitFor(async () => (await curUri()) === 'spotify:track:believer');
    await say(page, 'iris play stronger');
    await waitFor(async () => /Did you mean/.test(await hint()) || (await page.$('.option-card, [data-option]')) !== null);
    await say(page, 'iris option one');
    await waitFor(async () => (await curUri()) === 'spotify:track:strongerk');
    await say(page, 'iris previous song');
    check(await waitFor(async () => (await curUri()) === 'spotify:track:believer'), 'phase4: "previous" after a new play goes back to the song before it');
    await say(page, 'iris play stronger');
    await sleep(300);
    await say(page, 'iris option two');
    await waitFor(async () => (await curUri()) === 'spotify:track:strongerc');
    await page.click('#dockPrev');
    check(await waitFor(async () => (await curUri()) === 'spotify:track:believer'), 'phase4: the previous button does the same');
    await say(page, 'iris next');
    await waitFor(async () => (await curUri()) === 'spotify:track:believer:next');
    const prevCalls = (await calls(page)).filter((c) => c === 'previousTrack').length;
    await say(page, 'iris previous');
    check(await waitFor(async () => (await calls(page)).filter((c) => c === 'previousTrack').length > prevCalls), 'phase4: inside one album, previous is Spotify\'s own');

    // Opposite wishes get a question.
    await say(page, 'iris play sad happy songs');
    check(await waitFor(async () => /sad or happy/.test(await hint())), 'phase4: "sad happy songs" asks which');
    check(state.errors.length === 0, `phase4: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- Phase 5: discovery
  {
    const { page, ctx, state } = await newPage(browser);
    await waitFor(async () => (await text(page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await page.mouse.click(5, 895);
    const api = () => page.evaluate(() => window.__api.slice());
    const curUri = () => page.evaluate(() => window.__player && window.__player.state && window.__player.state.track_window.current_track.uri);
    const last = () => state.discovers[state.discovers.length - 1] || {};

    await say(page, 'iris play upbeat punjabi songs for the gym');
    check(await waitFor(() => state.discovers.length === 1), 'phase5: a mood/genre/activity request asks /api/discover');
    const d = last();
    check(d.preferences && d.preferences.activity === 'workout' && d.preferences.energy === 'upbeat' && d.preferences.genre === 'punjabi', `phase5: all three wishes are sent (${JSON.stringify(d.preferences)})`);
    check(state.resolves.length === 0, 'phase5: discovery is not a song-title search');
    check(await waitFor(async () => (await api()).some((l) => /PUT \/me\/player\/play\?device_id=fake-device/.test(l))) && await waitFor(async () => (await curUri()) === 'spotify:track:disc0'), 'phase5: the queue plays on this device');

    await say(page, 'iris same vibe but choose a different singer');
    check(await waitFor(() => state.discovers.length === 2), 'phase5: "same vibe" runs discovery again');
    const d2 = last();
    const singer = await page.evaluate(() => window.__player.state.track_window.current_track.artists[0].name);
    check(d2.preferences && d2.preferences.genre === 'punjabi' && (d2.exclude || []).includes(`artist:${singer}`), `phase5: same wishes, current singer excluded (${JSON.stringify(d2)})`);

    await say(page, 'iris play more songs like this');
    check(await waitFor(() => state.discovers.length === 3 && last().similarTo), `phase5: "more like this" asks for songs like the current artist (${JSON.stringify(last())})`);

    await say(page, 'iris kuch romantic chalao but arijit ke alawa');
    check(await waitFor(() => state.discovers.length === 4 && (last().exclude || []).includes('artist:arijit')), `phase5: "Arijit ke alawa" leaves Arijit out (${JSON.stringify(last())})`);
    check(state.errors.length === 0, `phase5: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- reduced motion + eye render
  {
    const { page, ctx, state } = await newPage(browser, { reducedMotion: 'reduce' });
    await waitFor(() => bodyHas(page, 'phase-idle'));
    await sleep(1500);
    const lit = await page.evaluate(() => {
      const c = document.getElementById('irisCanvas');
      const d = c.getContext('2d').getImageData(c.width / 2 - 100, c.height / 2 - 100, 200, 200).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
      return s / (d.length / 4);
    });
    check(lit > 5, `eye: canvas draws the iris (mean ${lit.toFixed(1)})`);
    check(state.errors.length === 0, `reduced motion: no page errors ${state.errors.join(' | ')}`);
    await ctx.close();
  }
};
