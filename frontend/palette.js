/**
 * Album cover -> the colours of the whole page and the iris.
 * Pure: RGBA pixels in, hex colours out (tested in test/palette.test.js). Works in OKLCH so
 * the lightness is fixed and text stays readable on any cover.
 */
(function (root) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  function toLch(r, g, b) {
    r = lin(r / 255); g = lin(g / 255); b = lin(b / 255);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
  }
  function hex(L, C, h) {
    for (; ; C -= 0.004) { // drop chroma until the colour fits sRGB
      const A = Math.max(C, 0) * Math.cos(h * Math.PI / 180), B = Math.max(C, 0) * Math.sin(h * Math.PI / 180);
      const l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3);
      const m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3);
      const s = Math.pow(L - 0.0894841775 * A - 1.291485548 * B, 3);
      const rgb = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
      if (C <= 0 || rgb.every((v) => v >= -0.001 && v <= 1.001)) {
        return '#' + rgb.map((v) => Math.round(255 * gam(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0')).join('');
      }
    }
  }
  const gap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  function fromPixels(d) {
    const bins = Array.from({ length: 36 }, () => ({ w: 0, x: 0, y: 0, c: 0 }));
    let colourful = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [L, C, h] = toLch(d[i], d[i + 1], d[i + 2]);
      n++;
      if (C < 0.04 || L < 0.15 || L > 0.96) continue;
      colourful++;
      const k = bins[Math.floor(h / 10) % 36], w = C;
      k.w += w; k.c += C * w; k.x += Math.cos(h * Math.PI / 180) * w; k.y += Math.sin(h * Math.PI / 180) * w;
    }
    if (colourful / n < 0.04) { // black-and-white cover: a silver eye
      return { bg: hex(0.20, 0.008, 230), outer: hex(0.55, 0.025, 230), inner: hex(0.80, 0.015, 220),
        hi: hex(0.95, 0.008, 220), ink: hex(0.96, 0.004, 220), accent: hex(0.90, 0.02, 220) };
    }
    const score = bins.map((_, i) => bins[i].w + 0.6 * (bins[(i + 35) % 36].w + bins[(i + 1) % 36].w));
    const pick = (i) => {
      let x = 0, y = 0, c = 0, w = 0;
      for (const j of [(i + 35) % 36, i, (i + 1) % 36]) { x += bins[j].x; y += bins[j].y; c += bins[j].c; w += bins[j].w; }
      return { h: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360, c: c / w, s: score[i] };
    };
    const order = score.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
    let a = pick(order[0][1]);
    let b = null;
    for (const [s, i] of order) {
      if (s < a.s * 0.12) break;
      const p = pick(i);
      if (gap(p.h, a.h) >= 40) { b = p; break; }
    }
    if (!b) b = { h: (a.h + 40) % 360, c: a.c };
    // The warmer of the two hues goes to the inner ring, as in a real eye.
    else if (gap(a.h, 75) < gap(b.h, 75)) { const t = a; a = b; b = t; }
    const ca = Math.min(1, a.c / 0.12), cb = Math.min(1, b.c / 0.12);
    return {
      bg: hex(0.30, 0.115 * ca, a.h), outer: hex(0.60, 0.17 * ca, a.h), inner: hex(0.80, 0.16 * cb, b.h),
      hi: hex(0.93, 0.08 * cb, b.h), ink: hex(0.95, 0.03, b.h), accent: hex(0.83, 0.15 * cb, b.h)
    };
  }
  const api = { fromPixels };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.IrisPalette = api;
})(typeof window !== 'undefined' ? window : globalThis);
