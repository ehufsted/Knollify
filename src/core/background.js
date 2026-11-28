// Suggest a canvas color: the one that lets these items come closest to the
// target.
//
// With about a hundred objects much of the canvas stays bare, and bare canvas
// is a color in the picture. A fast estimate, not a solve: each target pixel
// (of the prepared target, sampled on a coarse grid) will show either an item or the
// canvas. The items can cover a share c of the canvas, so the (1 − c) share of
// pixels where the canvas does better than the best-matching item goes to the
// canvas, and the rest to the items. A candidate's cost is the error that
// split leaves:
//
//   cost(bg) = Σ_p e_item(p) − Σ_{top (1−c) of p} max(0, e_item(p) − e_bg(p))
//
// with e_item(p) the error of the closest item mean color at p. Candidates are
// the target's main colors and a grey ramp; the best few are then polished by
// small steps in OKLab. Errors use the same OKLab weights as the objective
// (core/score.js), so Tone matching only cares about lightness.

import { rgbToOKLab, oklabToRgb, linearToHex, hexToLinear } from './color.js';
import { kmeansPoints } from './palette.js';

/**
 * @param {{width, height, data}} targetRGBA  the prepared target (small is fine)
 * @param {number[][]} itemLins  item mean colors, linear rgb
 * @param {number} share  the share of the canvas the items can cover (0..1)
 * @param {{wL: number, wC: number}} wts
 * @returns {{hex: string, cost: number, costOf: (hex: string) => number}}
 */
export function suggestCanvasColor(targetRGBA, itemLins, share, wts) {
  const { width: w, height: h, data } = targetRGBA;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
  const T = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const q = 4 * (y * w + x);
    const lin = [data[q], data[q + 1], data[q + 2]].map((v) => { const e = v / 255; return e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4); });
    T.push(rgbToOKLab(...lin));
  }
  const d = (p, q) => wts.wL * (p[0] - q[0]) ** 2 + wts.wC * ((p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
  const items = itemLins.map((c) => rgbToOKLab(...c));
  const eItem = T.map((t) => (items.length ? Math.min(...items.map((c) => d(t, c))) : 1));
  const base = eItem.reduce((s, v) => s + v, 0);
  const nBg = Math.round(Math.max(0, Math.min(1, 1 - share)) * T.length);
  const gains = new Float64Array(T.length);
  const cost = (lab) => {
    for (let i = 0; i < T.length; i++) gains[i] = Math.max(0, eItem[i] - d(T[i], lab));
    gains.sort();
    let g = 0;
    for (let i = gains.length - 1; i >= gains.length - nBg && i >= 0; i--) g += gains[i];
    return (base - g) / T.length;
  };
  const cands = kmeansPoints(targetRGBA, 8, 1, (r, g, b) => rgbToOKLab(r, g, b), 6000).centers;
  for (let i = 0; i <= 10; i++) cands.push(rgbToOKLab(...Array(3).fill(Math.pow(i / 10, 2.2))));
  const scored = cands.map((lab) => ({ lab, c: cost(lab) })).sort((a, b) => a.c - b.c).slice(0, 3);
  let best = scored[0];
  for (const s of scored) {
    let cur = s;
    for (const st of [0.04, 0.02, 0.01]) {
      let improved = true;
      while (improved) {
        improved = false;
        for (let ax = 0; ax < 3; ax++) for (const sg of [1, -1]) {
          const lab = cur.lab.slice();
          lab[ax] += sg * st * (ax ? 0.5 : 1);
          if (lab[0] < 0 || lab[0] > 1 || !inGamut(lab)) continue;
          const c = cost(lab);
          if (c < cur.c - 1e-12) { cur = { lab, c }; improved = true; }
        }
      }
    }
    if (cur.c < best.c) best = cur;
  }
  const hex = linearToHex(oklabToRgb(best.lab).map((v) => Math.max(0, Math.min(1, v))));
  return {
    hex, cost: best.c,
    costOf: (hx) => cost(rgbToOKLab(...hexToLinear(hx))),
  };
}

function inGamut(lab) {
  return oklabToRgb(lab).every((v) => v >= -0.001 && v <= 1.001);
}
