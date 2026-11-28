// Fit the target to what the objects can make.
//
// THE PROBLEM. The solver can only show the tones (and colors) the objects and
// the bare canvas have. A light picture and mostly dark objects: almost every
// object makes the match worse, so few are placed, and the result reads as
// nothing. Asking for a picture the objects CAN make works better: same
// shapes, same light-to-dark order, in the range on hand.
//
// THE RANGE. Seen from the viewing distance, objects and the canvas between
// them blend, so:
//   darkest   the darkest quarter of the objects (by area), packed as densely
//             as loose objects pack (PACK), the canvas showing between them
//   lightest  the bare canvas, or the lightest quarter of the objects packed
//             the same way, whichever is lighter
//
// TONES. A straight line in OKLab lightness, from the target's range (its
// P_LO..P_HI percentiles, so a few stray pixels do not set it):
//   narrower than what can be shown: STRETCHED onto it, so the objects'
//     whole range carries the picture (a flat, pale or murky picture gets
//     the contrast the objects can give it)
//   as wide or wider: LEFT AS IT IS. Where a picture is darker (or lighter)
//     than the objects can manage, the solver already does the right thing,
//     packing objects as tightly (or leaving canvas as bare) as it can.
//     Squashing it into the objects' range was tried and threw away contrast
//     (a dark painting came out washed out, with fewer objects placed), and
//     sliding it gained nothing.
// So with the fit on, a full-range picture is untouched.
// A straight line keeps every tone's order and spacing: it cannot posterize a
// gradient or amplify noise. (Matching the whole tone distribution was tried
// first and dropped: it washed out dark pictures and stretched noise.)
// `strength` blends between the original (0) and the fitted (1) lightness.
//
// COLORS (optional). Saturation is scaled down to what the objects reach: the
// target's chroma (OKLab a, b length) times min(1, objects' p95 / target p95).
// Hue is kept, and nothing is ever made more saturated. A strong color moved to
// a much darker or lighter tone may not exist; then chroma gives way, never
// lightness (inGamut).

import { LINEAR_LUT, rgbToOKLab, oklabToRgb, toEncoded } from './color.js';

const PACK = 0.8;              // how much of an area loose objects can cover at most
const P_LO = 0.02, P_HI = 0.98;

export const FIT_DEFAULT = { mode: 'tone', strength: 1 };

/**
 * The range the objects and canvas can show.
 * @param {object[]} items  usable items (rgba, mask, w, h, areaMm2, qty, meanLin)
 * @param {number[]} bgLin  canvas color, linear rgb
 * @returns {{Lmin: number, Lmax: number, chroma95: number}}
 */
export function fitProfile(items, bgLin) {
  const bgL = rgbToOKLab(...bgLin)[0];
  if (!items.length) return { Lmin: bgL, Lmax: bgL, chroma95: 0 };
  const mix = (c, t) => c.map((v, i) => t * v + (1 - t) * bgLin[i]);
  const Lof = (lin) => rgbToOKLab(...lin)[0];
  // items by lightness, each weighted by area × quantity
  const rows = items.map((t) => ({ L: Lof(t.meanLin), lin: t.meanLin, w: t.areaMm2 * (t.qty || 1) })).sort((a, b) => a.L - b.L);
  const total = rows.reduce((s, r) => s + r.w, 0);
  const quarterMean = (list) => {
    const acc = [0, 0, 0];
    let w = 0;
    for (const r of list) {
      const take = Math.min(r.w, total / 4 - w);
      if (take <= 0) break;
      for (let c = 0; c < 3; c++) acc[c] += r.lin[c] * take;
      w += take;
    }
    return acc.map((v) => v / Math.max(w, 1e-9));
  };
  const Lmin = Lof(mix(quarterMean(rows), PACK));
  const Lmax = Math.max(bgL, Lof(mix(quarterMean(rows.slice().reverse()), PACK)));
  // the objects' chroma (their own pixels, packed): what saturation they can show
  const ch = [];
  for (const t of items) {
    const n = t.w * t.h, step = Math.max(1, Math.floor(n / 400));
    for (let p = 0; p < n; p += step) {
      if (!t.mask[p]) continue;
      const o = [LINEAR_LUT[t.rgba[4 * p]], LINEAR_LUT[t.rgba[4 * p + 1]], LINEAR_LUT[t.rgba[4 * p + 2]]];
      const [, a, b] = rgbToOKLab(...mix(o, PACK));
      ch.push(Math.hypot(a, b));
    }
  }
  ch.sort((a, b) => a - b);
  return { Lmin: Math.min(Lmin, Lmax), Lmax, chroma95: ch.length ? ch[Math.floor(0.95 * (ch.length - 1))] : 0 };
}

/**
 * Linear RGB for an OKLab color, giving up chroma (never lightness or hue)
 * until it can be shown.
 */
function inGamut(L, a, b) {
  const ok = (rgb) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);
  const rgb = oklabToRgb([L, a, b]);
  if (ok(rgb)) return rgb;
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    if (ok(oklabToRgb([L, a * m, b * m]))) lo = m; else hi = m;
  }
  return oklabToRgb([L, a * lo, b * lo]);
}

/** The p-th percentile of a sorted array. */
const pct = (sorted, p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.round(p * (sorted.length - 1))))];

/**
 * The target fitted to a profile (encoded RGBA in and out; alpha kept).
 * @param {{mode: 'off'|'tone'|'color', strength: number}} fit
 */
export function applyFit(rgba, profile, fit) {
  if (!fit || fit.mode === 'off' || !(fit.strength > 0) || !profile) return rgba;
  const { width: w, height: h, data } = rgba;
  const n = w * h;
  const lab = new Float32Array(3 * n);
  for (let p = 0; p < n; p++) {
    const [L, a, b] = rgbToOKLab(LINEAR_LUT[data[4 * p]], LINEAR_LUT[data[4 * p + 1]], LINEAR_LUT[data[4 * p + 2]]);
    lab[3 * p] = L; lab[3 * p + 1] = a; lab[3 * p + 2] = b;
  }
  const Ls = new Float32Array(n);
  for (let p = 0; p < n; p++) Ls[p] = lab[3 * p];
  Ls.sort();
  const lo = pct(Ls, P_LO), hi = pct(Ls, P_HI);
  const want = profile.Lmax - profile.Lmin;
  if (!(hi - lo < want) && fit.mode === 'tone') return rgba;   // wide enough: left as it is
  const stretch = hi - lo < want;
  const scale = stretch && hi - lo > 1e-4 ? want / (hi - lo) : 1;
  const s = Math.max(0, Math.min(1, fit.strength));
  let chromaScale = 1;
  if (fit.mode === 'color') {
    const ch = new Float32Array(n);
    for (let p = 0; p < n; p++) ch[p] = Math.hypot(lab[3 * p + 1], lab[3 * p + 2]);
    ch.sort();
    const t95 = pct(ch, 0.95);
    if (t95 > 1e-4) chromaScale = 1 + s * (Math.min(1, profile.chroma95 / t95) - 1);
  }
  const out = new Uint8ClampedArray(data.length);
  for (let p = 0; p < n; p++) {
    const L = lab[3 * p];
    const target = stretch ? Math.max(0, Math.min(1, profile.Lmin + (L - lo) * scale)) : L;
    const Lf = L + s * (target - L);
    const rgb = inGamut(Lf, lab[3 * p + 1] * chromaScale, lab[3 * p + 2] * chromaScale);
    for (let c = 0; c < 3; c++) out[4 * p + c] = Math.round(255 * toEncoded(Math.max(0, Math.min(1, rgb[c]))));
    out[4 * p + 3] = data[4 * p + 3];
  }
  return { width: w, height: h, data: out };
}
