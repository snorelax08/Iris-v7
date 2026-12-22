// Smoke scenarios for the 2026-12-22 bug pass. Each one failed before its fix.
module.exports = async function bugfixes(browser, h) {
  const { newPage, check, sleep, text, visible, calls, say, bodyHas, waitFor } = h;
  const open = async () => {
    const s = await newPage(browser);
    await waitFor(async () => (await text(s.page, '#listeningStatus')) === 'Player ready');
    await waitFor(() => bodyHas(s.page, 'phase-idle'));
    await s.page.mouse.click(5, 895);
    return s;
  };
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const queryOf = (route) => JSON.parse(route.request().postData()).query;
  const curUri = (page) => page.evaluate(() => window.__player.state && window.__player.state.track_window.current_track.uri);
  const hint = (page) => text(page, '#matchHint');

  const scenarios = [
    async () => {
      const { page, ctx, state } = await open();
      await say(page, 'iris play believer');
      await waitFor(async () => (await curUri(page)) === 'spotify:track:believer');
      await waitFor(() => bodyHas(page, 'phase-idle'), 8000);
      const before = state.resolves.length;
      await say(page, 'irish pose');
      check(await waitFor(() => page.evaluate(() => window.__player.state.paused)) && state.resolves.length === before, 'fix: "Iris, pause" heard as "irish pose" pauses and searches nothing');
      await ctx.close();
    },
    async () => {
      const { page, ctx } = await open();
      await page.evaluate(() => { window.__player._play = () => {}; }); // accepted, never starts
      await say(page, 'iris play believer');
      check(await waitFor(async () => /isn't playing yet/.test(await hint(page)), 7000), 'fix: "isn\'t playing yet" is not replaced by "Playing ..."');
      await ctx.close();
    },
    async () => {
      const { page, ctx } = await open();
      await page.route('**/api/resolve', async (r) => {
        if (queryOf(r) !== 'slowone') return r.fallback();
        await sleep(2000);
        return json(r, 502, { error: 'x' });
      });
      await say(page, 'iris play slowone');
      await sleep(200);
      await say(page, 'iris play believer');
      await waitFor(async () => /Believer/.test(await hint(page)));
      await sleep(2300);
      check(/Believer/.test(await hint(page)), `fix: an old request's error doesn't replace the new result ("${await hint(page)}")`);
      await ctx.close();
    },
    async () => {
      const { page, ctx } = await open();
      await page.route('**/api/resolve', (r) => json(r, 401, { error: 'not_logged_in' }));
      await say(page, 'iris play believer');
      check(await waitFor(async () => /signed out of Spotify/.test(await hint(page))), 'fix: a lost sign-in says so, not "Search failed"');
      await ctx.close();
    },
    async () => {
      const { page, ctx, state } = await newPage(browser);
      await page.route('**/auth/token', (r) => json(r, 401, { error: 'refresh_failed' }));
      await page.reload();
      check(await waitFor(async () => /sign-in expired/.test(await text(page, '#stageNote'))), 'fix: a dead sign-in on load is not "Connecting" forever');
      check(state.errors.length === 0, `fix: dead sign-in, no page errors ${state.errors.join(' | ')}`);
      await ctx.close();
    },
    async () => {
      const { page, ctx } = await newPage(browser, { loggedIn: false });
      await page.goto('http://iris.local/?error=invalid_state');
      check(await waitFor(async () => /didn.t finish/.test(await text(page, '#stageNote'))) && await visible(page, '#stageNote'), 'fix: a failed Spotify sign-in shows a message');
      await ctx.close();
    },
    async () => {
      const { page, ctx, state } = await open();
      await say(page, 'iris option two');
      check(await waitFor(async () => /nothing to pick from/.test(await hint(page))) && state.resolves.length === 0, 'fix: "option two" with no options asks instead of searching');
      await say(page, 'iris play stronger');
      await waitFor(async () => /Did you mean/.test(await hint(page)));
      await say(page, 'iris option four');
      check(await waitFor(async () => /only 3 options/.test(await hint(page))), 'fix: "option four" of three says so');
      await ctx.close();
    },
    async () => {
      const { page, ctx } = await open();
      // Spotify's previous inside a context: back from the next song to the one before it.
      await page.evaluate(() => {
        window.__player.previousTrack = function () {
          this.calls.push('previousTrack');
          const t = this.state.track_window.current_track;
          this._set({ position: 0, track_window: { current_track: Object.assign({}, t, { uri: t.uri.replace(':next', '') }) } });
          return Promise.resolve();
        };
      });
      await say(page, 'iris play iris');
      await waitFor(async () => (await curUri(page)) === 'spotify:track:iris');
      await say(page, 'iris play believer');
      await waitFor(async () => (await curUri(page)) === 'spotify:track:believer');
      await page.click('#dockNext');
      await waitFor(async () => (await curUri(page)) === 'spotify:track:believer:next');
      await page.click('#dockPrev');
      await waitFor(async () => (await curUri(page)) === 'spotify:track:believer');
      await page.click('#dockPrev');
      check(await waitFor(async () => (await curUri(page)) === 'spotify:track:iris'), `fix: next, previous, previous keeps going back (${await curUri(page)}; ${(await calls(page)).slice(-3)})`);
      await ctx.close();
    },
    async () => {
      const { page, ctx, state } = await open();
      await page.route('**/api/collection', (r) => json(r, 200, { action: 'title', options: [], confidence: 0, message: '' }));
      await say(page, 'iris play believer song');
      check(await waitFor(async () => (await curUri(page)) === 'spotify:track:believer'), `fix: "play believer song" plays the song (${JSON.stringify(state.resolves)})`);
      await ctx.close();
    }
  ];
  await Promise.all(scenarios.map((s) => s()));
};
