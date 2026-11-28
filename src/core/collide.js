// Collision: no two items closer than the minimum gap, nothing off the canvas
// (or no more than the allowed overhang).
//
// AN OCCUPANCY GRID of CELL mm cells over the canvas holds which instance owns
// each cell. An item at a pose claims every cell whose CENTRE is within
//     thr = gap/2 + cellDiag/2 + pxDiag
// of the item, measured by the item's own distance field (the exact EDT of its
// mask, in mm). Two items that claim no common cell are at least `gap` apart:
//
//   If two items were closer than gap, the midpoint m of their closest pair of
//   points is within gap/2 of each. The cell containing m has its centre c
//   within cellDiag/2 of m, so c is within gap/2 + cellDiag/2 of each item.
//   The distance field is sampled at the item pixel nearest c, and is measured
//   to pixel CENTRES while the item is the union of pixel SQUARES: together at
//   most one pixel diagonal of error, which the pxDiag term absorbs. So both
//   items claim c's cell.
//
// The harness checks this against an independent exact measure (core/legal.js).
// The price is a little slack: up to cellDiag + 2·pxDiag (about 0.9 mm at the
// defaults) more than the gap between some pairs.
//
// POSITIONS live on the cell grid: an instance's centre is at (ax·CELL, ay·CELL)
// for integer anchors, so a footprint is a fixed set of cells relative to its
// anchor, computed once per (item, turn) and stored as row runs.

import { edt } from './edt.js';
import { poseTheta } from './poses.js';

export const CELL = 0.5;   // mm

/** The item's distance field, padded far enough that "beyond the pad" means "farther than thr". */
export function itemField(item, gapMm) {
  const pxDiag = Math.SQRT2 / item.pxPerMm;
  const thr = gapMm / 2 + (CELL * Math.SQRT2) / 2 + pxDiag;
  const pad = Math.ceil(thr * item.pxPerMm) + 2;
  const w = item.w + 2 * pad, h = item.h + 2 * pad;
  const m = new Uint8Array(w * h);
  for (let y = 0; y < item.h; y++) for (let x = 0; x < item.w; x++) m[(y + pad) * w + x + pad] = item.mask[y * item.w + x];
  const d = edt(m, w, h);
  for (let i = 0; i < d.length; i++) d[i] /= item.pxPerMm;
  return { pad, w, h, d, thr, R: Math.hypot(Math.max(item.cx, item.w - item.cx), Math.max(item.cy, item.h - item.cy)) / item.pxPerMm + thr };
}

/**
 * The cells an item claims at turn k, relative to its anchor.
 * @returns {{runs: Int32Array, core: Int32Array, cells: number, coreCells: number}}
 *   runs: [dy, dx0, dx1, ...] inclusive; core: the same for cells whose centre
 *   is on the item itself (for measuring overhang)
 */
export function footprint(item, field, k, step) {
  const th = poseTheta(item, k, step), c = Math.cos(th), s = Math.sin(th);
  const n = Math.ceil(field.R / CELL) + 1;
  const runs = [], core = [];
  let cells = 0, coreCells = 0;
  const { pad, w, h, d, thr } = field;
  const R = item.pxPerMm;
  for (let j = -n; j < n; j++) {
    let a = null, ca = null;
    for (let i = -n; i <= n; i++) {
      let hit = false, onItem = false;
      if (i < n) {
        const X = (i + 0.5) * CELL, Y = (j + 0.5) * CELL;
        // inverse rotation: canvas offset -> item-local mm -> padded crop px
        const u = c * X + s * Y, v = -s * X + c * Y;
        const px = Math.floor(item.cx + u * R) + pad, py = Math.floor(item.cy + v * R) + pad;
        if (px >= 0 && py >= 0 && px < w && py < h) {
          const dd = d[py * w + px];
          hit = dd <= thr;
          onItem = dd === 0;
        }
      }
      if (hit) { if (a === null) a = i; cells++; } else if (a !== null) { runs.push(j, a, i - 1); a = null; }
      if (onItem) { if (ca === null) ca = i; coreCells++; } else if (ca !== null) { core.push(j, ca, i - 1); ca = null; }
    }
  }
  return { runs: Int32Array.from(runs), core: Int32Array.from(core), cells, coreCells };
}

/**
 * @param {number} Wmm @param {number} Hmm
 * @param {number} overhang  the largest share (0..1) of an item's area allowed off the canvas; 0 = none
 */
export function createOccupancy(Wmm, Hmm, overhang = 0) {
  const cols = Math.ceil(Wmm / CELL - 1e-9), rows = Math.ceil(Hmm / CELL - 1e-9);
  const grid = new Int32Array(cols * rows);
  return {
    cols, rows, grid, overhang,

    /** Is the footprint at (ax, ay) free (cells owned by `self` count as free)? */
    test(fp, ax, ay, self = -1) {
      const r = fp.runs;
      for (let t = 0; t < r.length; t += 3) {
        const y = ay + r[t];
        let x0 = ax + r[t + 1], x1 = ax + r[t + 2];
        if (y < 0 || y >= rows || x0 < 0 || x1 >= cols) {
          if (!overhang) return false;
          if (y < 0 || y >= rows) continue;
          x0 = Math.max(0, x0); x1 = Math.min(cols - 1, x1);
        }
        const row = y * cols;
        for (let x = x0; x <= x1; x++) {
          const o = grid[row + x];
          if (o && o !== self + 1) return false;
        }
      }
      if (overhang) {
        let out = 0;
        const q = fp.core;
        for (let t = 0; t < q.length; t += 3) {
          const y = ay + q[t];
          for (let x = ax + q[t + 1]; x <= ax + q[t + 2]; x++) if (y < 0 || y >= rows || x < 0 || x >= cols) out++;
        }
        if (out > overhang * fp.coreCells) return false;
      }
      return true;
    },

    place(fp, ax, ay, id) { this.paint(fp, ax, ay, id + 1, 0); },
    remove(fp, ax, ay, id) { this.paint(fp, ax, ay, 0, id + 1); },

    /** Write `v` into the footprint's cells (only over `only` when it is non-zero). */
    paint(fp, ax, ay, v, only) {
      const r = fp.runs;
      for (let t = 0; t < r.length; t += 3) {
        const y = ay + r[t];
        if (y < 0 || y >= rows) continue;
        const row = y * cols;
        for (let x = Math.max(0, ax + r[t + 1]); x <= Math.min(cols - 1, ax + r[t + 2]); x++) {
          if (!only || grid[row + x] === only) grid[row + x] = v;
        }
      }
    },

    clear() { grid.fill(0); },
  };
}
