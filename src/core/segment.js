// Segmentation: the rectified inventory photo -> one region per object.
//
// BY BACKGROUND COLOR. The photo is of objects on a plain, matte background, so
// a pixel is an object if its color is far enough (ΔE, OKLab × 100) from the
// background's. The background color is found as the most common color (the
// background is the biggest thing in the photo), unless the user picks it.
//
// SHADOWS. A faint shadow is the background color, a little darker: lower
// lightness and proportionally less chroma, in the same hue. So for pixels
// darker than the background, darkening by up to `shadow` (a share of the
// background's OKLab lightness) is forgiven outright, and the chroma is
// compared against the background's own chroma scaled down to that darkness.
// Only darkening BEYOND that depth counts: a dark grey object is far darker
// than any soft shadow, so it is still found (forgiving a share of all
// darkening instead lost exactly those objects).
//
// CLEANUP. Opening by a disc of `cleanMm` removes specks and hairline bridges;
// holes are filled (objects are assumed to have none, so glare punched through
// an object closes up); regions under `minAreaMm2` are dropped as noise.
//
// FLAGS for the review screen: a region touching the frame may be cut off
// ('edge'); one much larger than the median may be touching objects ('large');
// one much smaller may be noise ('small').

import { LINEAR_LUT, rgbToOKLab, hexToLinear, linearToHex, oklabToRgb } from './color.js';
import { labelComponents, fillHoles, open } from './raster.js';

export const SEG_DEFAULTS = { bgHex: null, tol: 12, shadow: 0.15, cleanMm: 0.5, minAreaMm2: 20 };

/** The photo's most common color (the background), as OKLab; transparent pixels skipped. */
export function dominantColor(rgba) {
  const { width: w, height: h, data } = rgba;
  const N = 24, bins = new Map();
  const step = Math.max(1, Math.floor((w * h) / 60000));
  for (let i = 0; i < w * h; i += step) {
    const q = 4 * i;
    if (data[q + 3] < 128) continue;
    const lab = rgbToOKLab(LINEAR_LUT[data[q]], LINEAR_LUT[data[q + 1]], LINEAR_LUT[data[q + 2]]);
    const k = Math.min(N - 1, Math.floor(lab[0] * N)) * N * N +
      Math.max(0, Math.min(N - 1, Math.floor((lab[1] + 0.3) / 0.6 * N))) * N +
      Math.max(0, Math.min(N - 1, Math.floor((lab[2] + 0.3) / 0.6 * N)));
    const b = bins.get(k) || { n: 0, L: 0, a: 0, bb: 0 };
    b.n++; b.L += lab[0]; b.a += lab[1]; b.bb += lab[2];
    bins.set(k, b);
  }
  let best = null;
  for (const b of bins.values()) if (!best || b.n > best.n) best = b;
  if (!best) return [0.5, 0, 0];
  return [best.L / best.n, best.a / best.n, best.bb / best.n];
}

/**
 * Per-pixel distance from the background, ΔE (OKLab × 100), with the shadow
 * discount. Transparent pixels (outside the photo) read 0.
 */
export function backgroundDistance(rgba, bgLab, shadow) {
  const { width: w, height: h, data } = rgba;
  const out = new Float32Array(w * h);
  const [Lb, ab, bb] = bgLab;
  const depth = Math.max(0, Math.min(0.9, shadow)) * Lb;
  for (let i = 0; i < w * h; i++) {
    const q = 4 * i;
    if (data[q + 3] < 128) continue;
    const [L, a, b] = rgbToOKLab(LINEAR_LUT[data[q]], LINEAR_LUT[data[q + 1]], LINEAR_LUT[data[q + 2]]);
    let dL = L - Lb, ea = ab, eb = bb;
    if (dL < 0) {
      const k = Lb > 1e-3 ? L / Lb : 1;
      ea = ab * k; eb = bb * k;
      dL = Math.min(0, dL + depth);
    }
    out[i] = 100 * Math.hypot(dL, a - ea, b - eb);
  }
  return out;
}

/**
 * @param {{width, height, data}} rgba  the rectified photo
 * @param {object} o  SEG_DEFAULTS fields, plus pxPerMm and
 *   clear: [{x, y, r}] px discs to treat as background (the markers)
 * @returns {{bgHex: string, regions: Array<{x0, y0, w, h, mask: Uint8Array, area: number, flags: string[]}>,
 *            dropped: number, fg: Uint8Array}}
 *   regions in reading order (top to bottom, then left to right, by centre)
 */
export function segment(rgba, o) {
  const s = { ...SEG_DEFAULTS, ...o };
  const { width: w, height: h, data } = rgba;
  const bgLab = s.bgHex ? linToLab(hexToLinear(s.bgHex)) : dominantColor(rgba);
  const dist = backgroundDistance(rgba, bgLab, s.shadow);
  let fg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) fg[i] = dist[i] > s.tol ? 1 : 0;
  for (const c of s.clear || []) {
    const r2 = c.r * c.r;
    for (let y = Math.max(0, Math.floor(c.y - c.r)); y < Math.min(h, Math.ceil(c.y + c.r)); y++) {
      for (let x = Math.max(0, Math.floor(c.x - c.r)); x < Math.min(w, Math.ceil(c.x + c.r)); x++) {
        if ((x + 0.5 - c.x) ** 2 + (y + 0.5 - c.y) ** 2 <= r2) fg[y * w + x] = 0;
      }
    }
  }
  fg = open(fg, w, h, s.cleanMm * s.pxPerMm);
  fg = fillHoles(fg, w, h);

  const { labels, count, areas, boxes } = labelComponents(fg, w, h, true);
  const minPx = s.minAreaMm2 * s.pxPerMm * s.pxPerMm;
  const regions = [];
  let dropped = 0;
  // pixels outside the photo (transparent after rectifying) count as frame too
  const outside = (x, y) => x < 0 || y < 0 || x >= w || y >= h || data[4 * (y * w + x) + 3] < 128;
  for (let k = 1; k <= count; k++) {
    if (areas[k - 1] < minPx) { dropped++; continue; }
    const [x0, y0, x1, y1] = boxes[k - 1];
    const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
    const mask = new Uint8Array(rw * rh);
    let edge = false;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        if (labels[(y + y0) * w + x + x0] !== k) continue;
        mask[y * rw + x] = 1;
        if (!edge && (outside(x + x0 - 1, y + y0) || outside(x + x0 + 1, y + y0) || outside(x + x0, y + y0 - 1) || outside(x + x0, y + y0 + 1))) edge = true;
      }
    }
    regions.push({ x0, y0, w: rw, h: rh, mask, area: areas[k - 1], flags: edge ? ['edge'] : [] });
  }
  flagSizes(regions);
  // reading order by centre, in rows about one median height tall
  const med = median(regions.map((r) => r.h)) || 1;
  regions.sort((a, b) => Math.floor((a.y0 + a.h / 2) / med) - Math.floor((b.y0 + b.h / 2) / med) || (a.x0 + a.w / 2) - (b.x0 + b.w / 2));
  const bgLin = oklabToRgb(bgLab).map((v) => Math.max(0, Math.min(1, v)));
  return { bgHex: linearToHex(bgLin), regions, dropped, fg };
}

/** 'large' above LARGE × the median area, 'small' below SMALL ×. */
export function flagSizes(regions, LARGE = 4, SMALL = 0.15) {
  const med = median(regions.map((r) => r.area));
  for (const r of regions) {
    r.flags = r.flags.filter((f) => f !== 'large' && f !== 'small');
    if (regions.length >= 4 && r.area > LARGE * med) r.flags.push('large');
    if (regions.length >= 4 && r.area < SMALL * med) r.flags.push('small');
  }
}

export function median(xs) {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

const linToLab = (c) => rgbToOKLab(c[0], c[1], c[2]);
