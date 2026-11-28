// Homography, rectification, the corner markers and DPI reading.

import { section, check, num, makeRGBA } from './runner.js';
import { solveHomography, applyH, rectify, orderCorners } from '../src/core/homography.js';
import { detectMarkers, MARKER } from '../src/core/markers.js';
import { readDpi } from '../src/core/imagemeta.js';

/** A photo of a W×H mm board with the four markers at its corners, seen through homography Hp (board mm -> photo px). */
export function markerPhoto(Wmm, Hmm, quad, pw, ph) {
  const Hinv = solveHomography(quad, [[0, 0], [Wmm, 0], [Wmm, Hmm], [0, Hmm]]);
  const corners = [[0, 0], [Wmm, 0], [Wmm, Hmm], [0, Hmm]];
  const shade = (mx, my) => {
    for (const [cx, cy] of corners) {
      const dx = Math.abs(mx - cx), dy = Math.abs(my - cy);
      if (dx <= MARKER.paper / 2 && dy <= MARKER.paper / 2) {
        if (Math.hypot(mx - cx, my - cy) <= MARKER.dot / 2) return 0;
        if (dx <= MARKER.hole / 2 && dy <= MARKER.hole / 2) return 255;
        if (dx <= MARKER.outer / 2 && dy <= MARKER.outer / 2) return 0;
        return 255;
      }
    }
    // a mid-grey board with a few dark objects (no holes) on it
    if (Math.hypot(mx - Wmm * 0.4, my - Hmm * 0.5) < 30) return 30;
    if (Math.abs(mx - Wmm * 0.7) < 25 && Math.abs(my - Hmm * 0.35) < 12) return 20;
    return mx >= 0 && my >= 0 && mx <= Wmm && my <= Hmm ? 150 : 90;
  };
  return makeRGBA(pw, ph, (x, y) => {
    let s = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const [mx, my] = applyH(Hinv, x + 0.25 + 0.5 * i, y + 0.25 + 0.5 * j);
      s += shade(mx, my);
    }
    const v = s / 4;
    return [v, v, v];
  });
}

export function run() {
  section('core.calibrate', 'A homography from four points maps them exactly; a rectified grid lands where it should; the four printed markers are found in a tilted photo to within a pixel; scanner DPI is read from the file bytes.');

  const src = [[10, 20], [410, 5], [430, 300], [-5, 280]], dst = [[0, 0], [400, 0], [400, 300], [0, 300]];
  const H = solveHomography(src, dst);
  const err = Math.max(...src.map((p, i) => Math.hypot(applyH(H, ...p)[0] - dst[i][0], applyH(H, ...p)[1] - dst[i][1])));
  check('the homography maps its four points exactly', err < 1e-6, `max error ${err.toExponential(1)} px`);
  check('orderCorners recovers TL, TR, BR, BL from any order',
    JSON.stringify(orderCorners([src[2], src[0], src[3], src[1]])) === JSON.stringify(src));

  // rectify a perspective photo of a 10 mm checkerboard and check a square's colour lands at its mm position
  const W = 200, Hm = 140;
  const quad = [[30, 40], [560, 20], [600, 430], [10, 400]];
  const Hinv = solveHomography(quad, [[0, 0], [W, 0], [W, Hm], [0, Hm]]);
  const photo = makeRGBA(640, 460, (x, y) => {
    const [mx, my] = applyH(Hinv, x + 0.5, y + 0.5);
    const v = (Math.floor(mx / 10) + Math.floor(my / 10)) % 2 ? 230 : 25;
    return [v, v, v];
  });
  const rect = rectify(photo, quad, W, Hm, 2);
  let wrong = 0, tested = 0;
  for (let my = 2.5; my < Hm; my += 5) {
    for (let mx = 2.5; mx < W; mx += 5) {
      const fx = mx % 10, fy = my % 10;
      if (fx < 2 || fx > 8 || fy < 2 || fy > 8) continue;  // away from square edges
      const p = 4 * (Math.floor(my * 2) * rect.width + Math.floor(mx * 2));
      const want = (Math.floor(mx / 10) + Math.floor(my / 10)) % 2 ? 230 : 25;
      tested++;
      if (Math.abs(rect.data[p] - want) > 60) wrong++;
    }
  }
  check('a rectified checkerboard has every square at its true mm position', wrong === 0, `${wrong} of ${tested} square centres wrong; ${rect.width}×${rect.height} px at 2 px/mm`);

  // markers
  const Wb = 500, Hb = 350;
  const mq = [[120, 90], [1480, 60], [1530, 1050], [80, 1010]];
  const mp = markerPhoto(Wb, Hb, mq, 1600, 1100);
  const det = detectMarkers(mp);
  if (det.error) {
    check('the four corner markers are found', false, det.error);
  } else {
    const e = Math.max(...det.corners.map((c, i) => Math.hypot(c[0] - mq[i][0], c[1] - mq[i][1])));
    check('the four corner markers are found, in order, within 1.5 px of their true centres', e < 1.5, `max error ${num(e, 2)} px; marker side ${num(det.sizePx, 1)} px`);
  }
  const none = detectMarkers(makeRGBA(400, 300, () => [150, 150, 150]));
  check('a photo with no markers says so', !!none.error, none.error || '');

  // DPI
  const jfif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0x01, 0x2c, 0x01, 0x2c, 0, 0, 0xff, 0xd9, 0, 0, 0, 0]);
  check('a JPEG\'s JFIF density is read as DPI', readDpi(jfif) === 300, `read ${readDpi(jfif)}`);
  const png = new Uint8Array(8 + 12 + 9 + 12);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  png.set([0, 0, 0, 9, 0x70, 0x48, 0x59, 0x73], 8);   // length 9, 'pHYs'
  const ppm = Math.round(600 / 0.0254);
  png.set([ppm >>> 24, (ppm >> 16) & 255, (ppm >> 8) & 255, ppm & 255, ppm >>> 24, (ppm >> 16) & 255, (ppm >> 8) & 255, ppm & 255, 1], 16);
  check('a PNG\'s pHYs is read as DPI', readDpi(png) === 600, `read ${readDpi(png)}`);
}
