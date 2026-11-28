// Perspective correction: a photo taken not quite straight down is warped back
// to a true top view, in which every pixel is the same size in millimeters.
//
// FOUR POINTS ARE ENOUGH. A plane seen through a pinhole camera maps to the
// image by a projective transform (a homography, 8 unknowns), so the four
// corners of a rectangle of known size fix it exactly. They come from the
// printed corner markers (core/markers.js) or from four clicks on the corners
// of a background of known size.
//
// Corners are always ordered top-left, top-right, bottom-right, bottom-left,
// in the photo's pixel coordinates; the rectangle they stand for runs from
// (0,0) to (W,H) mm.

/**
 * The homography H (row-major 3×3, h22 = 1) taking each src[i] to dst[i].
 * @param {number[][]} src  four [x, y]
 * @param {number[][]} dst  four [x, y]
 */
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h) throw new Error('the four corners are degenerate (three in a line?)');
  return [...h, 1];
}

/** Gaussian elimination with partial pivoting; null if singular. */
export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/**
 * Four points in TL, TR, BR, BL order: sorted by angle about their centroid
 * (clockwise on screen, since y points down), starting from the one with the
 * least x + y.
 */
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const byAngle = pts.slice().sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  let tl = 0;
  for (let i = 1; i < 4; i++) if (byAngle[i][0] + byAngle[i][1] < byAngle[tl][0] + byAngle[tl][1]) tl = i;
  return [0, 1, 2, 3].map((k) => byAngle[(tl + k) % 4]);
}

/** Area of a quadrilateral (shoelace, absolute). */
export function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; a += q[i][0] * q[j][1] - q[j][0] * q[i][1]; }
  return Math.abs(a) / 2;
}

/** The photo's own resolution over the rectangle, px per mm (the geometric mean over the quad). */
export const sourcePxPerMm = (quad, Wmm, Hmm) => Math.sqrt(quadArea(quad) / (Wmm * Hmm));

/**
 * Warp the part of `rgba` inside `quad` to a W × H mm rectangle at `pxPerMm`.
 * Bilinear sampling (the output is never finer than the source's own
 * resolution, so there is nothing to average). Pixels that map outside the
 * photo come out transparent.
 * @returns {{width, height, data: Uint8ClampedArray}}
 */
export function rectify(rgba, quad, Wmm, Hmm, pxPerMm) {
  const w = Math.max(1, Math.round(Wmm * pxPerMm)), h = Math.max(1, Math.round(Hmm * pxPerMm));
  const H = solveHomography([[0, 0], [w, 0], [w, h], [0, h]], quad);
  const out = new Uint8ClampedArray(w * h * 4);
  const { width: sw, height: sh, data } = rgba;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const X = x + 0.5, Y = y + 0.5;
      const d = H[6] * X + H[7] * Y + H[8];
      const fx = (H[0] * X + H[1] * Y + H[2]) / d - 0.5;
      const fy = (H[3] * X + H[4] * Y + H[5]) / d - 0.5;
      const o = 4 * (y * w + x);
      if (!(fx > -1 && fy > -1 && fx < sw && fy < sh)) continue;
      const ix = Math.max(0, Math.min(sw - 2, Math.floor(fx))), iy = Math.max(0, Math.min(sh - 2, Math.floor(fy)));
      const tx = Math.max(0, Math.min(1, fx - ix)), ty = Math.max(0, Math.min(1, fy - iy));
      const p00 = 4 * (iy * sw + ix), p10 = p00 + 4, p01 = p00 + 4 * sw, p11 = p01 + 4;
      for (let c = 0; c < 4; c++) {
        out[o + c] = (data[p00 + c] * (1 - tx) + data[p10 + c] * tx) * (1 - ty) +
                     (data[p01 + c] * (1 - tx) + data[p11 + c] * tx) * ty;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** Scale an RGBA image by a plain factor (area average when shrinking), for scans and "photo width" calibration. */
export function scaleRGBA(rgba, f) {
  const { width: sw, height: sh, data } = rgba;
  const w = Math.max(1, Math.round(sw * f)), h = Math.max(1, Math.round(sh * f));
  if (w === sw && h === sh) return { width: w, height: h, data: new Uint8ClampedArray(data) };
  const sx = sw / w, sy = sh / h;
  if (!(sx >= 1 && sy >= 1)) return rectify(rgba, [[0, 0], [sw, 0], [sw, sh], [0, sh]], w, h, 1);
  const out = new Uint8ClampedArray(w * h * 4);
  const acc = new Float64Array(4);
  for (let y = 0; y < h; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < w; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      acc.fill(0);
      let ws = 0;
      for (let iy = Math.floor(y0); iy < Math.min(sh, Math.ceil(y1)); iy++) {
        const wy = Math.min(iy + 1, y1) - Math.max(iy, y0);
        if (wy <= 0) continue;
        for (let ix = Math.floor(x0); ix < Math.min(sw, Math.ceil(x1)); ix++) {
          const wgt = wy * (Math.min(ix + 1, x1) - Math.max(ix, x0));
          if (wgt <= 0) continue;
          const q = 4 * (iy * sw + ix);
          for (let c = 0; c < 4; c++) acc[c] += wgt * data[q + c];
          ws += wgt;
        }
      }
      const o = 4 * (y * w + x);
      for (let c = 0; c < 4; c++) out[o + c] = acc[c] / ws;
    }
  }
  return { width: w, height: h, data: out };
}
