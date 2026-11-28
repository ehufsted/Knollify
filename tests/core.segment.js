// Segmentation and items, on synthetic photos whose true objects are known.

import { section, check, num, synthItems } from './runner.js';
import { synthPhoto } from '../src/core/synth.js';
import { segment, median } from '../src/core/segment.js';
import { cutItem, mergeItems, splitItem, itemOutline, measureItem } from '../src/core/items.js';
import { encodeRLE, decodeRLE } from '../src/core/raster.js';
import { polyArea } from '../src/core/polygon.js';

export function run() {
  section('core.segment', 'Every object in a synthetic photo (soft shadows, sensor noise) is found once, at its true size to within 2% (median); merge, split, outlines and the mask encoding are lossless where they should be.');

  for (const name of ['mixed', 'bricks', 'leaves']) {
    const ph = synthPhoto(name, 5);
    const seg = segment(ph.rgba, { pxPerMm: ph.pxPerMm });
    const found = seg.regions.length, truth = ph.truth.length;
    check(`${name}: one region per object`, found === truth, `${found} regions for ${truth} objects; ${seg.dropped} specks dropped; background ${seg.bgHex}`);
    // match each truth object to the region containing its centre
    const errs = [];
    for (const t of ph.truth) {
      const x = Math.floor(t.cx * ph.pxPerMm), y = Math.floor(t.cy * ph.pxPerMm);
      const r = seg.regions.find((g) => x >= g.x0 && y >= g.y0 && x < g.x0 + g.w && y < g.y0 + g.h && g.mask[(y - g.y0) * g.w + x - g.x0]);
      if (r) errs.push(Math.abs(r.area / (ph.pxPerMm * ph.pxPerMm) - t.areaMm2) / t.areaMm2);
    }
    const med = median(errs), worst = Math.max(...errs);
    check(`${name}: areas within 2% (median) and 12% (worst: thin sticks)`, errs.length === truth && med < 0.02 && worst < 0.12,
      `median ${num(100 * med, 2)}%, worst ${num(100 * worst, 2)}% over ${errs.length} matched`);
  }

  const { items } = synthItems();
  const it = items[0];
  const rle = encodeRLE(it.mask);
  const back = decodeRLE(rle, it.mask.length);
  check('a mask survives the run-length encoding exactly', back.every((v, i) => v === it.mask[i]), `${it.mask.length} px -> ${rle.length} chars`);
  let threw = false;
  try { decodeRLE(rle + ',5', it.mask.length); } catch { threw = true; }
  check('damaged mask data is refused', threw);

  // outline area ~ mask area
  const loops = itemOutline(it);
  const oa = Math.abs(loops.reduce((s, L) => s + polyArea(L), 0));
  check('an item\'s outline encloses its area to within 3%', Math.abs(oa - it.areaMm2) / it.areaMm2 < 0.03, `outline ${num(oa, 1)} mm², mask ${num(it.areaMm2, 1)} mm²`);

  // split then merge gives back the same pixels
  const big = items.reduce((a, b) => (b.areaMm2 > a.areaMm2 ? b : a));
  const cx = big.cx, cy = big.cy;
  const parts = splitItem(big, [cx - Math.sin(big.axis) * 100, cy + Math.cos(big.axis) * 100], [cx + Math.sin(big.axis) * 100, cy - Math.cos(big.axis) * 100]);
  check('a cut across the middle splits an item in two', parts.length === 2, `${parts.length} parts, areas ${parts.map((p) => num(p.areaMm2, 0)).join(' + ')} of ${num(big.areaMm2, 0)} mm²`);
  const joined = mergeItems(parts, { id: 'm', name: 'm' });
  check('merging the halves gives back the item\'s exact area and centroid',
    Math.abs(joined.areaMm2 - big.areaMm2) < 1e-9 && Math.hypot(joined.cx + joined.x0 - cx - big.x0, joined.cy + joined.y0 - cy - big.y0) < 1e-9,
    `area ${num(joined.areaMm2, 2)} vs ${num(big.areaMm2, 2)} mm²`);

  // the long axis of a known bar
  const W = 120, H = 120, R = 2;
  const mask = new Uint8Array(W * H), rgba = new Uint8ClampedArray(W * H * 4);
  const ang = 0.6;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - 60, dy = y + 0.5 - 60;
    const u = dx * Math.cos(ang) + dy * Math.sin(ang), v = -dx * Math.sin(ang) + dy * Math.cos(ang);
    if (Math.abs(u) < 50 && Math.abs(v) < 8) { mask[y * W + x] = 1; rgba.set([200, 50, 50, 255], 4 * (y * W + x)); }
  }
  // a square has no moment axis; the smallest bounding rectangle still finds its sides
  const sq = new Uint8Array(W * H);
  const sa = 0.35;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - 60, dy = y + 0.5 - 60;
    if (Math.abs(dx * Math.cos(sa) + dy * Math.sin(sa)) < 30 && Math.abs(-dx * Math.sin(sa) + dy * Math.cos(sa)) < 30) sq[y * W + x] = 1;
  }
  const square = measureItem({ pxPerMm: R, w: W, h: H, mask: sq, rgba });
  const off = Math.abs(((((square.axis - sa) * 180) / Math.PI % 90) + 135) % 90 - 45);
  check('a square tilted 20° gets its axis along a side (so knolled squares sit square)', off < 1, `axis ${num((square.axis * 180) / Math.PI, 2)}°, ${num(off, 2)}° off a side`);
  const bar = measureItem({ pxPerMm: R, w: W, h: H, mask, rgba });
  check('the long axis (smallest bounding rectangle) of a 50×8 mm bar at 34.4° is found, with its length and width', Math.abs(bar.axis - ang) < 0.01 && Math.abs(bar.lenMm - 50) < 1.2 && Math.abs(bar.widMm - 8) < 1.2,
    `axis ${num((bar.axis * 180) / Math.PI, 2)}°, ${num(bar.lenMm, 1)} × ${num(bar.widMm, 1)} mm`);
}
