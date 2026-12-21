// Run with: npm test — backend/auth.js token refresh against a MOCK Spotify (no network).
'use strict';
const crypto = require('crypto');
const axios = require('axios');

const KEY = 'ab'.repeat(32); // throwaway test key
process.env.TOKEN_ENCRYPTION_KEY = KEY;
const { getValidAccessToken } = require('../backend/auth');

// Same format as encryptTokenBundle: iv.tag.data, base64.
function expiredSession() {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv);
  const data = Buffer.concat([c.update(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 0 }), 'utf8'), c.final()]);
  return { spotifyTokens: [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.'), save: (cb) => cb() };
}

(async () => {
  let fails = 0;
  const check = (ok, label) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  auth ${label}`); };
  console.error = () => {}; // the refresh failures below are expected
  const run = async (post) => {
    axios.post = post;
    const session = expiredSession();
    const token = await getValidAccessToken({ session, sessionID: crypto.randomUUID() }).catch((e) => e.message);
    return { session, token };
  };

  let r = await run(async () => { throw Object.assign(new Error('bad'), { response: { status: 400 } }); });
  check(r.token === 'refresh_failed' && !r.session.spotifyTokens, 'a rejected sign-in is forgotten, so Connect Spotify shows again');
  r = await run(async () => { throw Object.assign(new Error('busy'), { response: { status: 503 } }); });
  check(!!r.session.spotifyTokens, 'a Spotify outage keeps the sign-in');
  r = await run(async () => { throw new Error('ECONNRESET'); });
  check(!!r.session.spotifyTokens, 'a network error keeps the sign-in');
  r = await run(async () => ({ data: { access_token: 'new', expires_in: 3600 } }));
  check(r.token === 'new' && !!r.session.spotifyTokens, 'a normal refresh works');

  console.log(fails ? `\n${fails} AUTH TEST(S) FAILED` : '\nALL AUTH TESTS PASSED');
  process.exit(fails ? 1 : 0);
})();
