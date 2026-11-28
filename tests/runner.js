// Shared harness machinery: output accumulation, pass/fail lines, fixtures.
//
// NOTHING HERE TOUCHES THE DOM. tests/report.js paints the accumulated HTML in a
// browser; run-tests.mjs strips it to text under node/deno. Same test modules both
// ways. (Copied from Photo2Mosaic's, with this app's fixtures.)

import { mulberry32 } from '../src/shim/random.js';
import { synthPhoto } from '../src/core/synth.js';
import { segment } from '../src/core/segment.js';
import { cutItem } from '../src/core/items.js';

const html = [];
export const say = (s) => html.push(s);
export const getHtml = () => html.join('\n');
export const reset = () => { html.length = 0; };

export const num = (v, dp = 3) => (isFinite(v) ? v.toFixed(dp) : String(v));

const tally = { pass: 0, fail: 0 };
export const getTally = () => ({ ...tally });

/** One checked claim. `detail` is the measurement, so a failure says by how much. */
export function check(label, ok, detail = '') {
  if (ok) tally.pass++; else tally.fail++;
  say(`<p><span class="${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</span> ${label}` +
      (detail ? ` <span class="note">— ${detail}</span>` : '') + '</p>');
  return ok;
}

export const section = (title, blurb = '') => {
  say(`<h2>${title}</h2>`);
  if (blurb) say(`<p class="note">${blurb}</p>`);
};

export const mkRand = mulberry32;

/** An RGBA fixture from fn(x, y) -> [r, g, b] in 0-255. */
export function makeRGBA(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const p = 4 * (y * w + x);
      data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/** A target: a dark disc and a warm stripe on a light ground, so position and color both matter. */
export function targetFixture(w = 300, h = 200) {
  return makeRGBA(w, h, (x, y) => {
    const d = Math.hypot(x - w * 0.35, y - h * 0.5);
    if (d < h * 0.3) return [40, 40, 55];
    if (x > w * 0.7 && x < w * 0.85) return [220, 120, 40];
    return [225, 222, 210];
  });
}

const itemCache = new Map();
/** Items cut from a synthetic photo, through the real segmentation. Cached per (name, seed, count). */
export function synthItems(name = 'mixed', seed = 2, count = 30) {
  const key = `${name}/${seed}/${count}`;
  if (!itemCache.has(key)) {
    const ph = synthPhoto(name, seed, { count });
    const seg = segment(ph.rgba, { pxPerMm: ph.pxPerMm });
    const items = seg.regions.map((r, i) => cutItem(ph.rgba, r, { id: `s${i}`, name: `item ${i + 1}`, photoId: 'p', pxPerMm: ph.pxPerMm }));
    itemCache.set(key, { photo: ph, seg, items });
  }
  return itemCache.get(key);
}

export const baseInput = (items, over = {}) => ({
  items,
  targetRGBA: targetFixture(),
  canvas: { W: 300, H: 200, bgHex: '#e0ddd2', viewM: 1.2, ...(over.canvas || {}) },
  constraints: { rotation: 'knolled', snapDeg: 15, gapMm: 2, overhangPct: 0, ...(over.constraints || {}) },
  objective: { matching: 'color', blend: 0.5, ...(over.objective || {}) },
});
