// Items: one detected object each, cut out of its rectified photo.
//
//   { id, name, photoId, qty, excluded,
//     pxPerMm,               the photo's rectified resolution
//     x0, y0, w, h,          where the crop sits in the rectified photo, px
//     mask: Uint8Array w*h,  1 = object
//     rgba: Uint8ClampedArray w*h*4, white-balanced, alpha 0 off the mask
//     -- measured (measureItem) --
//     areaMm2, cx, cy,       centroid, crop px (pixel centres at +0.5)
//     axis,                  the long axis's angle in the crop, radians
//     lenMm, widMm,          extent along and across that axis
//     meanLin, meanHex, flags }
//
// THE LONG AXIS is the long side of the item's smallest bounding rectangle
// (measureItem). Every pose turns an item relative to it (core/poses.js), so
// "knolled" means that rectangle sits square to the canvas, whatever angle the
// item lay at in the photo. A round item's axis is arbitrary, which does not
// matter: it looks much the same at any turn.
//
// WHITE BALANCE multiplies linear RGB by per-channel gains that take the
// measured background to what it really is: grey of the same lightness
// ('neutral', for a white, grey or black background) or a color the user
// gives. The gains belong to the photo; items keep the corrected pixels.

import { LINEAR_LUT, toEncoded, linearToHex, hexToLinear, luminance } from './color.js';
import { labelComponents } from './raster.js';
import { traceLoops, simplifyLoop } from './contour.js';

/** Per-channel gains for a photo's white balance. */
export function whiteBalanceGains(measuredHex, mode, trueHex) {
  if (mode !== 'neutral' && mode !== 'color') return [1, 1, 1];
  const m = hexToLinear(measuredHex);
  const t = mode === 'neutral' ? Array(3).fill(luminance(m[0], m[1], m[2])) : hexToLinear(trueHex || '#808080');
  return m.map((v, c) => (v > 1e-4 ? Math.max(0.2, Math.min(5, t[c] / v)) : 1));
}

/** Gains applied to encoded pixels, in place. */
export function applyGains(data, gains) {
  if (gains[0] === 1 && gains[1] === 1 && gains[2] === 1) return data;
  const lut = gains.map((g) => {
    const t = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) t[i] = Math.round(255 * toEncoded(LINEAR_LUT[i] * g));
    return t;
  });
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[0][data[i]]; data[i + 1] = lut[1][data[i + 1]]; data[i + 2] = lut[2][data[i + 2]];
  }
  return data;
}

/**
 * Cut one item out of a rectified photo.
 * @param {{width, height, data}} photo  rectified, already white-balanced
 * @param {{x0, y0, w, h, mask}} region
 */
export function cutItem(photo, region, fields) {
  const { x0, y0, w, h, mask } = region;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      const q = 4 * ((y + y0) * photo.width + x + x0);
      rgba[4 * p] = photo.data[q]; rgba[4 * p + 1] = photo.data[q + 1]; rgba[4 * p + 2] = photo.data[q + 2];
      rgba[4 * p + 3] = 255;
    }
  }
  return measureItem({ qty: 1, excluded: false, flags: [], ...fields, x0, y0, w, h, mask: Uint8Array.from(mask), rgba });
}

/** Fill in the measured fields from mask and pixels. Returns the item. */
export function measureItem(it) {
  const { w, h, mask, rgba, pxPerMm } = it;
  let n = 0, sx = 0, sy = 0;
  const acc = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      n++; sx += x + 0.5; sy += y + 0.5;
      acc[0] += LINEAR_LUT[rgba[4 * p]]; acc[1] += LINEAR_LUT[rgba[4 * p + 1]]; acc[2] += LINEAR_LUT[rgba[4 * p + 2]];
    }
  }
  if (!n) throw new Error('an item with no pixels');
  const cx = sx / n, cy = sy / n;
  let m20 = 0, m02 = 0, m11 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      m20 += dx * dx; m02 += dy * dy; m11 += dx * dy;
    }
  }
  // the edges of the mask, for the bounding-rectangle search
  const bx = [], by = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !mask[y * w + x - 1] || !mask[y * w + x + 1] || !mask[(y - 1) * w + x] || !mask[(y + 1) * w + x]) {
        bx.push(x + 0.5 - cx); by.push(y + 0.5 - cy);
      }
    }
  }
  const extent = (a) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < bx.length; i++) {
      const u = bx[i] * ca + by[i] * sa, v = -bx[i] * sa + by[i] * ca;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    return [u1 - u0 + 1, v1 - v0 + 1];
  };
  // THE AXIS is the long side of the smallest bounding rectangle: what "square
  // to the edges" means when knolling. For an elongated item it is the moment
  // axis; for a square or round one the moments say nothing, but the smallest
  // rectangle still finds the square's sides. Coarse search over 90°, then refined.
  const momentAxis = 0.5 * Math.atan2(2 * m11, m20 - m02);
  let best = momentAxis, bestA = Infinity;
  const tryAngle = (a) => { const [L, W] = extent(a); if (L * W < bestA - 1e-9) { bestA = L * W; best = a; } };
  tryAngle(momentAxis);
  for (let d = 0; d < 90; d += 1) tryAngle((d * Math.PI) / 180);
  for (const step of [0.25, 0.05]) {
    const c = best;
    for (let d = -4; d <= 4; d++) tryAngle(c + (d * step * Math.PI) / 180);
  }
  let [L, W] = extent(best);
  if (W > L) { best += Math.PI / 2; [L, W] = [W, L]; }
  best = Math.atan2(Math.sin(best), Math.cos(best));
  it.areaMm2 = n / (pxPerMm * pxPerMm);
  it.cx = cx; it.cy = cy; it.axis = best;
  it.lenMm = L / pxPerMm;
  it.widMm = W / pxPerMm;
  it.meanLin = acc.map((v) => v / n);
  it.meanHex = linearToHex(it.meanLin);
  return it;
}

/**
 * Join items from the same photo into one (the user says two regions are one
 * object). Pixels come from the items themselves.
 */
export function mergeItems(items, fields) {
  if (items.length < 2) throw new Error('select two or more items to merge');
  if (items.some((t) => t.photoId !== items[0].photoId)) throw new Error('items from different photos cannot be merged');
  const x0 = Math.min(...items.map((t) => t.x0)), y0 = Math.min(...items.map((t) => t.y0));
  const x1 = Math.max(...items.map((t) => t.x0 + t.w)), y1 = Math.max(...items.map((t) => t.y0 + t.h));
  const w = x1 - x0, h = y1 - y0;
  const mask = new Uint8Array(w * h), rgba = new Uint8ClampedArray(w * h * 4);
  for (const t of items) {
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const p = y * t.w + x;
        if (!t.mask[p]) continue;
        const q = (y + t.y0 - y0) * w + x + t.x0 - x0;
        mask[q] = 1;
        for (let c = 0; c < 4; c++) rgba[4 * q + c] = t.rgba[4 * p + c];
      }
    }
  }
  const a = items[0];
  return measureItem({
    id: a.id, name: a.name, photoId: a.photoId, pxPerMm: a.pxPerMm, qty: a.qty, excluded: false, flags: [],
    ...fields, x0, y0, w, h, mask, rgba,
  });
}

/**
 * Cut an item along the line p -> q (crop px). Each side's connected pieces
 * become items; pieces under `minPx` pixels are dropped.
 * @returns {object[]} the new items (empty fields `id` and `name` to fill in)
 */
export function splitItem(it, p, q, minPx = 20) {
  const { w, h } = it;
  const ex = q[0] - p[0], ey = q[1] - p[1];
  const out = [];
  for (const side of [1, -1]) {
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x;
        if (!it.mask[k]) continue;
        const s = ex * (y + 0.5 - p[1]) - ey * (x + 0.5 - p[0]);
        if (Math.sign(s || 1) === side) m[k] = 1;
      }
    }
    const { labels, count, areas, boxes } = labelComponents(m, w, h, false);
    for (let c = 1; c <= count; c++) {
      if (areas[c - 1] < minPx) continue;
      const [bx0, by0, bx1, by1] = boxes[c - 1];
      const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
      const mask = new Uint8Array(bw * bh), rgba = new Uint8ClampedArray(bw * bh * 4);
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const k = (y + by0) * w + x + bx0;
          if (labels[k] !== c) continue;
          const d = y * bw + x;
          mask[d] = 1;
          for (let ch = 0; ch < 4; ch++) rgba[4 * d + ch] = it.rgba[4 * k + ch];
        }
      }
      out.push(measureItem({
        id: '', name: '', photoId: it.photoId, pxPerMm: it.pxPerMm, qty: 1, excluded: false, flags: [],
        x0: it.x0 + bx0, y0: it.y0 + by0, w: bw, h: bh, mask, rgba,
      }));
    }
  }
  return out;
}

/**
 * The item's outline loops, in mm, relative to its centroid, unrotated:
 * [{xs, ys}]. Traced between pixel centres and simplified to within a third of
 * a pixel, so it hugs the mask to about the photo's own resolution.
 */
export function itemOutline(it) {
  const { w, h, mask, pxPerMm } = it;
  const field = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) field[i] = mask[i] ? 0 : 1;
  const loops = traceLoops(field, w, h, 0.5);
  const out = [];
  for (const L of loops) {
    const s = simplifyLoop(L.xs, L.ys, 0.35);
    if (s.xs.length < 3) continue;
    out.push({ xs: s.xs.map((x) => (x - it.cx) / pxPerMm), ys: s.ys.map((y) => (y - it.cy) / pxPerMm) });
  }
  return out;
}

/**
 * Items of one photo in READING ORDER: rows from top to bottom, each row left
 * to right. Objects lie scattered, not in rows, so a row is grown down the
 * photo: sorted by the centre of their bounding boxes, an item joins the
 * current row while its centre is within ROW × the median item height below
 * the row's first item, and starts the next row otherwise.
 */
export function readingOrder(items, ROW = 0.6) {
  const c = items.map((t) => ({ t, x: t.x0 + t.w / 2, y: t.y0 + t.h / 2 }));
  const hs = items.map((t) => t.h).sort((a, b) => a - b);
  const mh = hs.length ? hs[hs.length >> 1] : 1;
  c.sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  for (let i = 0; i < c.length;) {
    let j = i + 1;
    while (j < c.length && c[j].y - c[i].y < ROW * mh) j++;
    out.push(...c.slice(i, j).sort((a, b) => a.x - b.x).map((e) => e.t));
    i = j;
  }
  return out;
}

/**
 * The inventory number of every item that will be solved with (excluded ones
 * get none): 1, 2, 3, ... in reading order within each photo, photo after
 * photo. It is the one number an object has everywhere: on the inventory
 * pages, the sheets, the key and in the app. Copies of an item share it.
 * @param {string[]} photoOrder  photo ids in order
 * @param {Set<string>|null} only  number only these items (the ones a layout
 *   uses, when the guide leaves unused items out); the rest get none
 * @returns {Map<string, number>} item id -> number
 */
export function inventoryNumbers(items, photoOrder, only = null) {
  const out = new Map();
  let n = 0;
  for (const pid of photoOrder) {
    for (const t of readingOrder(items.filter((t) => t.photoId === pid && !t.excluded && (!only || only.has(t.id))))) out.set(t.id, ++n);
  }
  return out;
}

/** Total area of the items that will be solved with, counting quantities. */
export const inventoryArea = (items) => items.reduce((s, t) => s + (t.excluded ? 0 : t.areaMm2 * (t.qty || 1)), 0);
