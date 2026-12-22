// Run with: npm test   (plain node) — album cover colours -> page palette (frontend/palette.js).
'use strict';
const { fromPixels } = require('../frontend/palette.js');

let fails = 0;
const check = (ok, label) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  palette ${label}`); };

const cover = (...colours) => Uint8ClampedArray.from(Array.from({ length: 1024 }, (_, i) => [...colours[i % colours.length], 255]).flat());
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const COVERS = {
  'red and gold': cover([140, 28, 44], [247, 163, 38]),
  'blue and gold': cover([15, 63, 122], [233, 185, 73]),
  'bright yellow': cover([255, 240, 0]),
  'neon green': cover([0, 255, 40], [255, 0, 200]),
  'pale pastel': cover([240, 220, 230], [210, 235, 240]),
  'almost black': cover([8, 6, 10]),
  'black and white': cover([0, 0, 0], [255, 255, 255]),
  'one flat grey': cover([128, 128, 128])
};
for (const [name, px] of Object.entries(COVERS)) {
  const p = fromPixels(px);
  check(['bg', 'outer', 'inner', 'hi', 'ink', 'accent'].every((k) => /^#[0-9a-f]{6}$/.test(p[k])), `${name}: six valid colours`);
  check(contrast(p.ink, p.bg) >= 7, `${name}: text is readable (${contrast(p.ink, p.bg).toFixed(1)}:1)`);
  check(contrast(p.accent, p.bg) >= 4.5, `${name}: buttons are readable (${contrast(p.accent, p.bg).toFixed(1)}:1)`);
}
const [r, g, b] = rgb(fromPixels(COVERS['red and gold']).bg);
check(r > g && r > b, 'a red cover gives a red page');
const grey = rgb(fromPixels(COVERS['black and white']).inner);
check(Math.max(...grey) - Math.min(...grey) < 25, 'a black and white cover gives a silver eye');
check(JSON.stringify(fromPixels(COVERS['blue and gold'])) === JSON.stringify(fromPixels(COVERS['blue and gold'])), 'the same cover always gives the same colours');

console.log(fails ? `\n${fails} PALETTE TEST(S) FAILED` : '\nALL PALETTE TESTS PASSED');
process.exit(fails ? 1 : 0);
