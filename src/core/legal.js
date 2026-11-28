// The independent legality check: is a finished physical layout buildable?
//
// It does not use the occupancy grid (core/collide.js) at all, so it can catch
// that grid being wrong. Each item is taken for what it is, the union of its
// mask's pixel squares, turned and placed exactly as the layout says:
//
//   GAP. Between two items, the distance between any two pixel squares is at
//   least the distance between their centres minus half of each one's diagonal.
//   So the least boundary-pixel-centre distance, minus those half-diagonals, is
//   a lower bound on the true gap (and never more than a pixel diagonal under
//   it). Only boundary pixels need checking, plus one containment test per
//   pair, for an item lying wholly inside another.
//
//   EDGE. With no overhang allowed, every boundary pixel square must lie inside
//   the canvas.

import { poseTheta } from './poses.js';

/** Centres of an item's boundary pixels (a set pixel with an unset 4-neighbour), crop px. */
export function boundaryPixels(item) {
  const { w, h, mask } = item;
  const out = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !mask[y * w + x - 1] || !mask[y * w + x + 1] || !mask[(y - 1) * w + x] || !mask[(y + 1) * w + x]) out.push(x + 0.5, y + 0.5);
    }
  }
  return out;
}

const toWorld = (item, pose, step, pts) => {
  const th = poseTheta(item, pose.k, step), c = Math.cos(th), s = Math.sin(th);
  const out = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i += 2) {
    const u = (pts[i] - item.cx) / item.pxPerMm, v = (pts[i + 1] - item.cy) / item.pxPerMm;
    out[i] = pose.x + c * u - s * v;
    out[i + 1] = pose.y + s * u + c * v;
  }
  return out;
};

/** Is canvas point (x, y) on the item's mask at this pose? */
function onItem(item, pose, step, x, y) {
  const th = poseTheta(item, pose.k, step), c = Math.cos(th), s = Math.sin(th);
  const dx = x - pose.x, dy = y - pose.y;
  const px = Math.floor(item.cx + (c * dx + s * dy) * item.pxPerMm), py = Math.floor(item.cy + (-s * dx + c * dy) * item.pxPerMm);
  return px >= 0 && py >= 0 && px < item.w && py < item.h && item.mask[py * item.w + px] === 1;
}

/**
 * @param {Array<{item: object, x: number, y: number, k: number}>} placed
 * @param {{W: number, H: number, gapMm: number, step: number, overhang: number}} o
 * @returns {{minGap: number, pairs: Array<[number, number, number]>, offCanvas: number[]}}
 *   minGap: the least gap found (Infinity with fewer than two items);
 *   pairs: [i, j, gap] closer than gapMm (with 1e-6 slack); offCanvas: indexes
 *   past the edge when no overhang is allowed
 */
export function verifyLayout(placed, o) {
  const pts = placed.map((p) => toWorld(p.item, p, o.step, p.item.boundary || (p.item.boundary = boundaryPixels(p.item))));
  const half = placed.map((p) => Math.SQRT1_2 / p.item.pxPerMm);
  const cell = Math.max(2, o.gapMm + 2);
  const grid = new Map();
  pts.forEach((P, i) => {
    for (let t = 0; t < P.length; t += 2) {
      const key = Math.floor(P[t] / cell) * 100003 + Math.floor(P[t + 1] / cell);
      let a = grid.get(key);
      if (!a) grid.set(key, a = []);
      a.push(i, t);
    }
  });
  const best = new Map();   // "i,j" -> least centre distance
  pts.forEach((P, i) => {
    for (let t = 0; t < P.length; t += 2) {
      const gx = Math.floor(P[t] / cell), gy = Math.floor(P[t + 1] / cell);
      for (let a = gx - 1; a <= gx + 1; a++) {
        for (let b = gy - 1; b <= gy + 1; b++) {
          const list = grid.get(a * 100003 + b);
          if (!list) continue;
          for (let q = 0; q < list.length; q += 2) {
            const j = list[q];
            if (j <= i) continue;
            const Q = pts[j], u = list[q + 1];
            const d = Math.hypot(P[t] - Q[u], P[t + 1] - Q[u + 1]);
            const key = i * 65536 + j;
            if (!(best.get(key) <= d)) best.set(key, d);
          }
        }
      }
    }
  });
  let minGap = Infinity;
  const pairs = [];
  for (const [key, d] of best) {
    const i = Math.floor(key / 65536), j = key % 65536;
    const g = d - half[i] - half[j];
    if (g < minGap) minGap = g;
    if (g < o.gapMm - 1e-6) pairs.push([i, j, g]);
  }
  // one item wholly inside another leaves no boundary points near each other
  for (let i = 0; i < placed.length; i++) {
    for (let j = 0; j < placed.length; j++) {
      if (i === j) continue;
      const P = pts[i];
      if (onItem(placed[j].item, placed[j], o.step, P[0], P[1]) && !pairs.some((p) => (p[0] === Math.min(i, j) && p[1] === Math.max(i, j)))) {
        pairs.push([Math.min(i, j), Math.max(i, j), -1]);
        minGap = Math.min(minGap, -1);
      }
    }
  }
  const offCanvas = [];
  if (!o.overhang) {
    pts.forEach((P, i) => {
      const e = half[i];
      for (let t = 0; t < P.length; t += 2) {
        if (P[t] - e < -1e-6 || P[t + 1] - e < -1e-6 || P[t] + e > o.W + 1e-6 || P[t + 1] + e > o.H + 1e-6) { offCanvas.push(i); return; }
      }
    });
  }
  return { minGap, pairs, offCanvas };
}
