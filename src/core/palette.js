// k-means in OKLab: the target's main colors, which the canvas-color
// suggestion (core/background.js) tries as starting points.
//
// HalftoneCuttable's kmeansPoints, as copied into Photo2Mosaic's
// core/palette.js: seeded k-means++ on a fixed budget of sampled pixels, 25
// Lloyd iterations, so the same image gives the same clusters.

import { mulberry32 } from '../shim/random.js';
import { LINEAR_LUT, rgbToOKLab } from './color.js';

/**
 * Seeded k-means++ over sampled pixels, in the point space `toPoint` maps a
 * linear pixel into (copied from HalftoneCuttable's kmeansPoints, which takes
 * encoded values; this takes linear ones). Empty clusters are dropped.
 * @returns {{centers:number[][], mass:number[]}}
 */
export function kmeansPoints(rgba, n, seed, toPoint, budget = 20000) {
  const total = rgba.width * rgba.height;
  const stride = Math.max(1, Math.floor(total / budget));
  const pts = [];
  for (let i = 0; i < total; i += stride) {
    const q = 4 * i;
    pts.push(toPoint(LINEAR_LUT[rgba.data[q]], LINEAR_LUT[rgba.data[q + 1]], LINEAR_LUT[rgba.data[q + 2]]));
  }
  const N = pts.length, D = pts[0].length;
  const rand = mulberry32(seed);
  const d2 = (a, b) => { let s = 0; for (let d = 0; d < D; d++) s += (a[d] - b[d]) ** 2; return s; };

  // k-means++ seeding (stops early when every point is already a centre)
  const centers = [pts[Math.floor(rand() * N)].slice()];
  const dist = new Float64Array(N).fill(Infinity);
  while (centers.length < n) {
    const c = centers[centers.length - 1];
    let sum = 0;
    for (let i = 0; i < N; i++) { dist[i] = Math.min(dist[i], d2(pts[i], c)); sum += dist[i]; }
    if (!(sum > 0)) break;
    let t = rand() * sum, pick = N - 1;
    for (let i = 0; i < N; i++) { t -= dist[i]; if (t <= 0) { pick = i; break; } }
    centers.push(pts[pick].slice());
  }

  const K = centers.length;
  const mass = new Float64Array(K);
  for (let it = 0; it < 25; it++) {
    const acc = centers.map(() => new Array(D).fill(0));
    mass.fill(0);
    for (let i = 0; i < N; i++) {
      let bi = 0, bd = Infinity;
      for (let k = 0; k < K; k++) { const dd = d2(pts[i], centers[k]); if (dd < bd) { bd = dd; bi = k; } }
      mass[bi]++;
      for (let d = 0; d < D; d++) acc[bi][d] += pts[i][d];
    }
    for (let k = 0; k < K; k++) if (mass[k] > 0) centers[k] = acc[k].map((v) => v / mass[k]);
  }
  const keep = [...centers.keys()].filter((k) => mass[k] > 0);
  return { centers: keep.map((k) => centers[k]), mass: keep.map((k) => mass[k] / N) };
}

/** The image's N clusters in OKLab. */
export const paletteClusters = (rgba, n, seed = 1) => kmeansPoints(rgba, Math.max(1, Math.round(n)), seed, (r, g, b) => rgbToOKLab(r, g, b));
