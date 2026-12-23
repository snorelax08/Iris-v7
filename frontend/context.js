/**
 * IrisContext (Phase 4): what "that", "this", "uska" and a follow-up answer refer to.
 *
 * Pure logic, no SDK, DOM or network: app.js keeps the state and executes the plan; the
 * tests run the same rules in Node against fixtures (test/context.test.js).
 *
 *   trackFromState(sdkState)        -> the "now" snapshot app.js remembers
 *   plan(intent, snap)              -> what to do for a reference / clarify intent
 *   answer(intent, awaiting, nowMs) -> rewrite the reply to Iris's last question
 *
 * snap = { now: trackFromState(...) | null, options: [...shown options], current: index,
 *          discovery: the last discover request | null }
 * A plan is one of:
 *   { do: 'play', target }       target is a track or { kind, uri, name } context
 *   { do: 'collection', request } POST /api/collection
 *   { do: 'discover', request }   POST /api/discover (Phase 5)
 *   { do: 'resume' }
 *   { do: 'ask', message, awaiting? }
 *   { do: 'none' }               not a reference: the normal song search handles it
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IrisContext = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // An unanswered question stops applying after this long, or after one reply.
  const AWAIT_MS = 30000;

  function trackFromState(state) {
    const track = state && state.track_window && state.track_window.current_track;
    if (!track) return null;
    const artist = (track.artists || [])[0] || {};
    return {
      uri: track.uri,
      name: track.name,
      albumUri: track.album && track.album.uri ? track.album.uri : null,
      artistUri: artist.uri || null,
      artistName: artist.name || null,
      contextUri: state.context && state.context.uri ? state.context.uri : null
    };
  }

  const ask = (message, awaiting) => (awaiting ? { do: 'ask', message, awaiting } : { do: 'ask', message });
  const play = (target) => ({ do: 'play', target });
  const discover = (request) => ({ do: 'discover', request: Object.assign({ preferences: {}, exclude: [] }, request) });

  function plan(intent, snap) {
    const refs = intent.references || [];
    const ent = intent.entities || {};
    const has = (r) => refs.includes(r);
    const now = (snap && snap.now) || null;
    const options = (snap && snap.options) || [];

    switch (intent.intent) {
      case 'PLAY_ARTIST':
      case 'SEARCH_ARTIST':
        if (has('currentArtist') || ent.artistRef) {
          if (now && now.artistUri) return play({ kind: 'artist', uri: now.artistUri, name: now.artistName || 'this artist', artists: ['Artist'] });
          return ask('Which artist do you mean?', { kind: 'artist' });
        }
        if (!ent.artist) return { do: 'none' };
        return { do: 'collection', request: Object.assign({ kind: 'artist', query: ent.artist }, ent.orTitle ? { orTitle: true } : {}) };

      case 'PLAY_ALBUM':
      case 'SEARCH_ALBUM':
        if (ent.artistRef) {
          if (now && now.artistName) return { do: 'collection', request: { kind: 'album', artist: now.artistName } };
          return ask('Which artist do you mean?', { kind: 'artist' });
        }
        if (!ent.title && !ent.artist) return { do: 'none' };
        return { do: 'collection', request: { kind: 'album', title: ent.title || '', artist: ent.artist || '' } };

      case 'PLAY_PLAYLIST':
      case 'SEARCH_PLAYLIST': {
        const title = ent.title || intent.query;
        if (!title || title === 'playlist') return { do: 'none' };
        return { do: 'collection', request: { kind: 'playlist', title, owner: ent.owner || '' } };
      }

      case 'PLAY_CONTEXT':
        if (has('lastTrack') || has('currentTrack')) {
          if (!now) return ask('Nothing has played yet. Which song do you want?', { kind: 'song' });
          if (has('currentTrack') && !has('lastTrack')) return { do: 'resume' };
          return play({ uri: now.uri, albumUri: now.albumUri, name: now.name, artists: [now.artistName || ''] });
        }
        if (has('currentAlbum')) {
          if (now && now.albumUri) return play({ kind: 'album', uri: now.albumUri, name: 'this album', artists: ['Album'] });
          return ask('Which album do you mean?', { kind: 'album' });
        }
        if (has('currentPlaylist')) {
          if (now && now.contextUri && /:playlist:/.test(now.contextUri)) return play({ kind: 'playlist', uri: now.contextUri, name: 'this playlist', artists: ['Playlist'] });
          return ask('Which playlist do you mean?', { kind: 'playlist' });
        }
        if (has('lastOptions') || has('lastSuggestion')) {
          if (!options.length) return ask("There's nothing to pick from right now. Which song do you want?", { kind: 'song' });
          if (typeof ent.index === 'number') {
            return options[ent.index] ? play(options[ent.index]) : ask(`There are only ${options.length} options. Which one?`);
          }
          // "Haan yehi wala" accepts the option on screen.
          if (has('lastOptions')) return play(options[snap.current >= 0 ? snap.current : 0]);
          // "The one you suggested" with several on screen: don't guess.
          if (options.length === 1) return play(options[0]);
          return ask('Which one: option one, two or three?');
        }
        return ask('Which one do you mean?', { kind: 'song' });

      case 'DISCOVER_SIMILAR': {
        // Phase 5: "something like The Weeknd", "more songs like this", "same vibe, but a
        // different singer". Similar = the artist's own tags in the seed list.
        const last = snap && snap.discovery;
        if (ent.similarTo) return discover({ similarTo: ent.similarTo, preferences: intent.preferences || {} });
        if (has('currentDiscovery')) {
          const other = (intent.exclude || []).includes('artist:current');
          if (last) {
            const exclude = (last.exclude || []).concat(other && now && now.artistName ? [`artist:${now.artistName}`] : []);
            return discover(Object.assign({}, last, { exclude }));
          }
          if (now && now.artistName) return discover({ similarTo: now.artistName, excludeSimilar: other });
          return ask('What kind of music do you want?');
        }
        if (has('currentTrack')) {
          if (now && now.artistName) return discover({ similarTo: now.artistName });
          return ask('Play something first, then ask for more like it.');
        }
        return { do: 'none' };
      }

      case 'DISCOVER_BY_MOOD':
      case 'DISCOVER_BY_GENRE':
      case 'DISCOVER_BY_ACTIVITY':
      case 'DISCOVER_BY_LANGUAGE':
      case 'DISCOVER_BY_ERA':
      case 'REFINE_CURRENT_DISCOVERY': {
        // A refinement ("more upbeat", "Hindi mein") changes the last discovery; with
        // none, it is a fresh one.
        const last = intent.intent === 'REFINE_CURRENT_DISCOVERY' && snap && snap.discovery;
        const prefs = Object.assign({}, last ? last.preferences : {}, intent.preferences || {});
        const exclude = (last ? last.exclude || [] : []).concat(intent.exclude || [])
          .map((e) => (e === 'artist:current' ? (now && now.artistName ? `artist:${now.artistName}` : null) : e))
          .filter(Boolean);
        if (!Object.keys(prefs).length) {
          if (last) return discover(last);
          return ask('What kind of music do you want?');
        }
        return discover({ preferences: prefs, exclude, similarTo: last ? last.similarTo : undefined });
      }

      case 'CLARIFY_REQUEST': {
        const e = intent.entities || {};
        // Only a "which song" question can take a free-text answer; "volume max or the
        // song Maximum?" and "sad or happy?" are answered with a fresh command.
        const awaiting = /^Which\b/.test(intent.question || '') ? { kind: 'song', artist: e.artist || '', from: e.from || '' } : null;
        return ask(intent.question || 'Which one do you mean?', awaiting);
      }

      default:
        return { do: 'none' };
    }
  }

  /**
   * The reply to Iris's last question. Only a plain song request (what a free-text
   * answer parses as) is rewritten; any real command ("pause", "option two") wins.
   * awaiting = { kind: 'song'|'artist'|'album'|'playlist', artist?, from?, at }
   */
  function answer(intent, awaiting, nowMs) {
    if (!awaiting || nowMs - awaiting.at > AWAIT_MS) return intent;
    if (!intent || intent.type !== 'play_song' || intent.intent !== 'PLAY_TRACK' || !intent.query) return intent;
    const q = intent.query;
    const reply = Object.assign({}, intent, { implicit: false, answered: awaiting.kind });
    switch (awaiting.kind) {
      case 'song': {
        // Keep what the first request already said: "that song by Arijit" + "Kesariya".
        const extra = [awaiting.artist, awaiting.from].filter((w) => w && !q.includes(w.toLowerCase()));
        return Object.assign(reply, { query: [q].concat(extra).join(' ') });
      }
      case 'artist':
        return Object.assign(reply, { intent: 'PLAY_ARTIST', entities: { collection: 'artist', artist: q } });
      case 'album':
        return Object.assign(reply, { intent: 'PLAY_ALBUM', entities: { collection: 'album', title: q } });
      case 'playlist':
        return Object.assign(reply, { intent: 'PLAY_PLAYLIST', entities: { collection: 'playlist', title: q } });
      default:
        return intent;
    }
  }

  // One word after "Iris" that Chrome wrote down wrong. "Pause" came back as "pose", "response"
  // and "i response" over music (real logs, 2026-12-23) and played the song Pose; "falls" came
  // with "pauls / paul's / paul" as the other readings and played Falls. So one reading that
  // sounds like "pause" is enough for a lone word. "Play pose" and "play falls" still play.
  const SOUNDS_LIKE_PAUSE = /^(i )?(pose|paws|response|respon|paul'?s?|caused)$/;
  // "Gaana roko" came back as "ganaroko", "canaruko", "gunnaroko", "ghana rocco", "gana rupo" and
  // "donna roku" (real voice, 2026-12-23).
  const SOUNDS_LIKE_GAANA_ROKO = /^(gh?|c|k|d)[aeiou]+n+[aeiou]* ?r[aeiou]+[ckp]+[aeiou]+$/;
  const CONTROLS = ['pause', 'resume', 'next', 'previous', 'restart', 'mute', 'unmute'];
  // `texts` are the words behind `others`. A reading with fewer words only lost some of the name
  // ("next" for "next semester"), so it can't turn the name into a command.
  const wordCount = (t) => t.replace(/^i /, '').split(' ').length;
  function misheard(intent, others, texts) {
    if (!intent || intent.type !== 'play_song' || !intent.implicit || intent.query.split(' ').length > 2) return intent;
    const command = (others || []).find((o, i) => CONTROLS.includes(o.type) && wordCount(texts[i]) >= wordCount(intent.query));
    const readings = [intent].concat(intent.query.includes(' ') ? [] : others || []);
    const pause = readings.some((o) => o.type === 'play_song' && o.implicit && (SOUNDS_LIKE_PAUSE.test(o.query) || SOUNDS_LIKE_GAANA_ROKO.test(o.query)));
    const type = command ? command.type : pause ? 'pause' : null;
    return type ? Object.assign({}, command || { intent: 'PAUSE', confidence: 0.8 }, { type, misheard: intent.query }) : intent;
  }

  // ---- Going back across Iris's own plays ----
  // Each Iris play starts a NEW Spotify context (the song's album, an artist, a
  // playlist), and Spotify's "previous" only moves inside the current context. So after
  // "play Response" replaced Kesariya, previous could never reach Kesariya (real-account
  // check 2026-12-20). Iris keeps its own short list of what played.
  const HISTORY_MAX = 10;

  // -> a new history with `track` ({ uri, albumUri, name }) added, unless it is already last.
  // fresh = Iris just started this track. Otherwise, returning to the song before means the
  // user went back: drop the song they left, or the next "previous" would go forward to it.
  function remember(history, track, fresh) {
    if (!track || !track.uri) return history;
    const last = history[history.length - 1];
    if (last && last.uri === track.uri) return history;
    const before = history[history.length - 2];
    if (!fresh && before && before.uri === track.uri) return history.slice(0, -1);
    return history.concat([{ uri: track.uri, albumUri: track.albumUri || null, name: track.name || '' }]).slice(-HISTORY_MAX);
  }

  // "Previous" goes back to the song before Iris's last play only while that play's
  // first song is still on; once the user moves inside the new context, Spotify's own
  // previous is right. -> the history entry to play, or null for Spotify's previous.
  function backTarget(history, freshUri, nowUri) {
    if (!freshUri || !nowUri || freshUri !== nowUri || history.length < 2) return null;
    const cur = history[history.length - 1];
    return cur.uri === nowUri ? history[history.length - 2] : null;
  }

  return { trackFromState, plan, answer, misheard, AWAIT_MS, remember, backTarget, HISTORY_MAX };
});
