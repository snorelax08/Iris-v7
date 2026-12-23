// Wake word baseline in real Chrome. Usage:
//   node evaluation/wake/run.js <clips folder> [query, e.g. "local=1&music=20"] [chrome path]
// See README.md in this folder. Needs no Spotify, no .env and no microphone.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const clipsDir = path.resolve(process.argv[2] || '');
const query = process.argv[3] || '';
const chrome = process.argv[4] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const { extractIntent } = require(path.join(ROOT, 'shared', 'intent.js'));
const IrisContext = require(path.join(ROOT, 'frontend', 'context.js'));

const FILES = {
  '/shared/intent.js': path.join(ROOT, 'shared', 'intent.js'),
  '/clips.json': path.join(clipsDir, 'clips.json'),
  '/bench.html': path.join(__dirname, 'bench.html'),
  '/bench.js': path.join(__dirname, 'bench.js')
};
for (const f of ['context.js', 'voice.js', 'voicelevel.js', 'duck.js']) FILES[`/frontend/${f}`] = path.join(ROOT, 'frontend', f);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wav': 'audio/wav' };

function report(r) {
  if (r.error) { console.log(r.error); return; }
  // The same reading of misheard words as app.js.
  const meant = (c) => IrisContext.misheard(extractIntent(c.command), c.alts.map((a) => extractIntent(a)), c.alts).type;
  // For a song, only words that were in the clip: "play falling stars" is not "play Believer".
  const said = (row, c) => row.want !== 'play_song' || extractIntent(c.command).query.split(' ').every((w) => row.text.toLowerCase().includes(w));
  const right = (row) => row.commands.some((c) => meant(c) === row.want && said(row, c));
  console.log(JSON.stringify(r.info));
  for (const music of [...new Set(r.rows.map((x) => x.music))]) {
    const rows = r.rows.filter((x) => x.music === music);
    const wake = rows.filter((x) => x.kind === 'wake');
    const other = rows.filter((x) => x.kind === 'other');
    const woke = (x) => x.wakeMs !== null || x.commands.length > 0; // a quick final can skip the wake event
    const ms = wake.filter((x) => x.wakeMs !== null).map((x) => x.wakeMs).sort((a, b) => a - b);
    console.log(`music ${music === 'none' ? 'off' : music + ' dB below the voice'}: woke ${wake.filter(woke).length}/${wake.length}, right command ${wake.filter(right).length}/${wake.length}, ` +
      `false wakes ${other.filter(woke).length}/${other.length}, middle wake time ${ms.length ? ms[ms.length >> 1] + ' ms' : '-'}`);
    for (const x of rows) {
      if (x.kind === 'wake' ? !right(x) : woke(x)) console.log(`   [${x.voice}] "${x.text}" -> ${JSON.stringify(x.commands.map((c) => c.command))} | ${x.log.join(' ; ')}`);
    }
  }
}

const profile = process.env.PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'iris-wake-'));
let browser = null;
const finish = (code) => { if (browser) browser.kill(); server.close(); process.exit(code); };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (req.method === 'POST' && url === '/result') {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      res.end();
      const r = JSON.parse(body);
      fs.writeFileSync(path.join(clipsDir, `result-${query.replace(/[^a-z0-9]+/gi, '_') || 'today'}.json`), JSON.stringify(r, null, 1));
      report(r);
      finish(r.error ? 1 : 0);
    });
    return;
  }
  const file = url.startsWith('/clips/') ? path.join(clipsDir, path.basename(url)) : FILES[url];
  if (!file || !fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
server.listen(0, '127.0.0.1', () => {
  browser = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean),
    `http://127.0.0.1:${server.address().port}/bench.html?${query}`], { stdio: 'ignore' });
  setTimeout(() => { console.log('No result after 60 minutes'); finish(1); }, 3600000).unref();
});
