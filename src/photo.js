// One inventory photo, start to finish: calibrate, rectify, segment, white-
// balance, cut items. DOM-free; photoWorker.js runs it off the main thread and
// the harness calls it directly.
//
// CALIBRATION METHODS (photo.calib.method):
//   markers  four printed corner markers (core/markers.js), detected here;
//            the rectangle between their centres is sizeMm
//   corners  four clicked corners (calib.corners, photo px) of a rectangle of sizeMm
//   scale    no perspective correction: the scale alone, from a scanner's DPI
//            or from the photo's full width in mm
//
// RESOLUTION. The rectified photo is at most MAX_PX_PER_MM (finer than any
// printed sheet needs) and never finer than the photo itself was over that
// area, and holds at most MAX_PIXELS.

import { rectify, scaleRGBA, sourcePxPerMm } from './core/homography.js';
import { detectMarkers, MARKER } from './core/markers.js';
import { segment } from './core/segment.js';
import { whiteBalanceGains, applyGains, cutItem } from './core/items.js';
import { decodeRLE } from './core/raster.js';

export const MAX_PX_PER_MM = 4;
const MAX_PIXELS = 14e6;

/**
 * @param {{width, height, data}} rgba  the photo as loaded
 * @param {object} photo  {id, calib, seg, wb}
 * @param {object[]|null} keep  saved items to cut again instead of segmenting:
 *   [{id, name, qty, excluded, x0, y0, w, h, mask (RLE text)}]
 * @returns {{rect, pxPerMm, Wmm, Hmm, bgHex, gains, items, dropped, corners, warnings}}
 */
export function processPhoto(rgba, photo, keep = null) {
  const c = photo.calib;
  const warnings = [];
  let rect, R, Wmm, Hmm, corners = null, clear = [];
  if (c.method === 'scale') {
    const src = c.scale.kind === 'dpi' ? c.scale.dpi / 25.4 : rgba.width / c.scale.widthMm;
    Wmm = rgba.width / src; Hmm = rgba.height / src;
    R = Math.min(MAX_PX_PER_MM, src, Math.sqrt(MAX_PIXELS / (Wmm * Hmm)));
    rect = scaleRGBA(rgba, R / src);
    R = rect.width / Wmm;     // exactly, after rounding the size
  } else {
    if (c.method === 'markers') {
      const det = detectMarkers(rgba);
      if (det.error) throw new Error(`corner markers: ${det.error}. Check that all four are in the photo, or click the corners instead.`);
      corners = det.corners;
    } else {
      corners = c.corners;
      if (!corners) throw new Error('click the four corners of the background first');
    }
    Wmm = c.sizeMm.w; Hmm = c.sizeMm.h;
    const src = sourcePxPerMm(corners, Wmm, Hmm);
    R = Math.min(MAX_PX_PER_MM, src, Math.sqrt(MAX_PIXELS / (Wmm * Hmm)));
    if (src < 2) warnings.push(`the photo has only ${src.toFixed(1)} px per mm over the background: small items will be rough`);
    rect = rectify(rgba, corners, Wmm, Hmm, R);
    R = rect.width / Wmm;
    if (c.method === 'markers') {
      clear = [[0, 0], [rect.width, 0], [rect.width, rect.height], [0, rect.height]].map(([x, y]) => ({ x, y, r: MARKER.clear * R }));
    }
  }

  const seg = segment(rect, { ...photo.seg, pxPerMm: R, clear });
  const gains = whiteBalanceGains(seg.bgHex, photo.wb.mode, photo.wb.hex);
  applyGains(rect.data, gains);

  let items;
  if (keep) {
    items = [];
    for (const t of keep) {
      if (t.x0 + t.w > rect.width || t.y0 + t.h > rect.height) { warnings.push(`${t.name || 'an item'} no longer fits the photo and was left out`); continue; }
      let mask;
      try { mask = decodeRLE(t.mask, t.w * t.h); } catch { warnings.push(`${t.name || 'an item'}: damaged outline, left out`); continue; }
      try {
        items.push(cutItem(rect, { x0: t.x0, y0: t.y0, w: t.w, h: t.h, mask }, { id: t.id, name: t.name, qty: t.qty, excluded: t.excluded, photoId: photo.id, pxPerMm: R }));
      } catch { warnings.push(`${t.name || 'an item'}: empty, left out`); }
    }
  } else {
    items = seg.regions.map((r, i) => cutItem(rect, r, {
      id: `${photo.id}-${i + 1}`, name: '', photoId: photo.id, pxPerMm: R, flags: r.flags,
    }));
  }
  return { rect, pxPerMm: R, Wmm, Hmm, bgHex: seg.bgHex, gains, items, dropped: seg.dropped, corners, warnings };
}
