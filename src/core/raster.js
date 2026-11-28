// Binary-mask operations shared by segmentation, the corner markers and the
// items: connected components, hole filling, and morphology by true discs.
//
// Masks are Uint8Array w*h, row-major, 1 = set. Morphology goes through the
// exact Euclidean distance transform (core/edt.js), so "grow by r" is a disc of
// radius r at any angle, not a square.

import { edt } from './edt.js';

/**
 * Label connected components of the set pixels.
 * @param {boolean} conn8  diagonal neighbours connect (8-connectivity)
 * @returns {{labels: Int32Array, count: number, areas: number[], boxes: number[][]}}
 *   labels 0 = unset, 1..count; boxes[k-1] = [x0, y0, x1, y1] inclusive
 */
export function labelComponents(mask, w, h, conn8 = true) {
  const labels = new Int32Array(w * h);
  const areas = [], boxes = [];
  const stack = new Int32Array(w * h);
  let count = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || labels[s]) continue;
    count++;
    let top = 0, area = 0;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    stack[top++] = s; labels[s] = count;
    while (top) {
      const p = stack[--top];
      const x = p % w, y = (p - x) / w;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!conn8 && dx && dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !labels[q]) { labels[q] = count; stack[top++] = q; }
        }
      }
    }
    areas.push(area); boxes.push([x0, y0, x1, y1]);
  }
  return { labels, count, areas, boxes };
}

/**
 * Set every unset pixel that cannot reach the border through unset pixels
 * (4-connected, so a hole sealed by a diagonal pair of set pixels is a hole).
 * Objects are assumed to have no holes, so this turns a speckled or glare-
 * punched mask back into one solid region.
 */
export function fillHoles(mask, w, h) {
  const out = Uint8Array.from(mask);
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (p) => { if (!out[p] && !seen[p]) { seen[p] = 1; stack[top++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (top) {
    const p = stack[--top];
    const x = p % w, y = (p - x) / w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  for (let p = 0; p < w * h; p++) if (!out[p] && !seen[p]) out[p] = 1;
  return out;
}

/** Keep pixels farther than r from every unset pixel (erosion by a disc). */
export function erode(mask, w, h, r) {
  if (r <= 0) return Uint8Array.from(mask);
  const inv = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) inv[p] = mask[p] ? 0 : 1;
  const d = edt(inv, w, h);
  const out = new Uint8Array(w * h);
  // the border counts as unset: a mask touching the frame erodes from it too
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const edge = Math.min(x + 1, y + 1, w - x, h - y);
      out[p] = mask[p] && d[p] > r && edge > r ? 1 : 0;
    }
  }
  return out;
}

/** Set pixels within r of a set pixel (dilation by a disc). */
export function dilate(mask, w, h, r) {
  if (r <= 0) return Uint8Array.from(mask);
  const d = edt(mask, w, h);
  const out = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) out[p] = d[p] <= r ? 1 : 0;
  return out;
}

export const open = (m, w, h, r) => dilate(erode(m, w, h, r), w, h, r);
export const close = (m, w, h, r) => erode(dilate(m, w, h, r), w, h, r);

/**
 * Run-length text for a mask, for project files: alternating run lengths of
 * 0s and 1s (starting with 0s), base-36, comma separated.
 */
export function encodeRLE(mask) {
  const runs = [];
  let v = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    const b = mask[i] ? 1 : 0;
    if (b === v) n++;
    else { runs.push(n); v = b; n = 1; }
  }
  runs.push(n);
  return runs.map((r) => r.toString(36)).join(',');
}

/** The inverse of encodeRLE; throws if the runs do not add up to `len`. */
export function decodeRLE(text, len) {
  const out = new Uint8Array(len);
  let i = 0, v = 0;
  for (const t of String(text).split(',')) {
    const n = parseInt(t, 36);
    if (!(n >= 0) || i + n > len) throw new Error('mask data is damaged');
    if (v) out.fill(1, i, i + n);
    i += n; v ^= 1;
  }
  if (i !== len) throw new Error('mask data is damaged');
  return out;
}
