// The objective: how different the layout looks from the target, seen from the
// viewing distance.
//
//   J = Σ_s α_s · mean_p w(p) · d( B_s[R](p), B_s[T](p) )
//
// over two scales s: COARSE, a blur of σ_c (what the picture reads as from the
// viewing distance), and FINE, σ_c/4 at weight ALPHA_FINE (so edges and small
// features are not ignored). R is the render (objects on the canvas color), T
// the prepared target, both in linear light; d compares in OKLab: wL·ΔL² +
// wC·(Δa² + Δb²), with wC = 0 for Tone matching, 1 for Color, the blend
// slider's value between.
//
// THE RENDER IS BLURRED AS A DIFFERENCE FROM THE CANVAS: B_s[R] = bg +
// blur_s(R − bg), with zero outside the canvas (the surroundings read as canvas
// color). Blurring is linear, so B_s[R] = bg + Σ_items blur_s(Δ_item), and in
// physical mode an item never overlaps another, so what lies under it is
// always the canvas: Δ_item = α·(color − bg), whatever else is placed. Each
// (item, turn) therefore has ONE blurred stamp, the same wherever it goes.
// Scoring a move is adding and subtracting stamps over a window and comparing
// that window in OKLab, no render and no blur per move. That is what makes
// thousands of moves a second possible.
//
// Stamps are anchored at whole working pixels, so a pose's position is
// scored to within half a working pixel (about 1 mm at the defaults); the
// collision grid (core/collide.js) places it exactly.

import { rgbToOKLab, toEncoded } from './color.js';
import { poseTheta } from './poses.js';

export const SQUINT_DEG = 0.2;     // coarse blur σ = viewing distance · tan(SQUINT_DEG)
export const ALPHA_FINE = 0.35;
const MAX_WORK = 320;              // working pixels on the canvas's long side, at most

/** Blur sizes (mm) and working resolution for a canvas seen from viewM meters. */
export function viewModel(Wmm, Hmm, viewM) {
  const sigmaC = viewM * 1000 * Math.tan((SQUINT_DEG * Math.PI) / 180);
  const mmPerPx = Math.max(Math.max(Wmm, Hmm) / MAX_WORK, sigmaC / 3, 0.5);
  const w = Math.max(8, Math.round(Wmm / mmPerPx)), h = Math.max(8, Math.round(Hmm / mmPerPx));
  return { sigmaCmm: sigmaC, sigmaFmm: sigmaC / 4, mmPerPx: Wmm / w, w, h };
}

/** Matching style -> OKLab weights. */
export function matchWeights(matching, blend = 0.5) {
  if (matching === 'tone') return { wL: 1, wC: 0 };
  if (matching === 'color') return { wL: 1, wC: 1 };
  return { wL: 1, wC: Math.max(0, Math.min(1, blend)) };
}

function gaussKernel(sigma) {
  if (!(sigma > 0.3)) return null;
  const r = Math.ceil(3 * sigma);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** Separable blur of a 3-channel float image; `edge` 'zero' or 'replicate'. */
export function blur3(src, w, h, kern, edge) {
  if (!kern) return Float32Array.from(src);
  const r = (kern.length - 1) / 2;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0, b = 0, c = 0;
      for (let i = -r; i <= r; i++) {
        let xx = x + i;
        if (xx < 0 || xx >= w) { if (edge === 'zero') continue; xx = xx < 0 ? 0 : w - 1; }
        const q = 3 * (y * w + xx), k = kern[i + r];
        a += src[q] * k; b += src[q + 1] * k; c += src[q + 2] * k;
      }
      const o = 3 * (y * w + x);
      tmp[o] = a; tmp[o + 1] = b; tmp[o + 2] = c;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0, b = 0, c = 0;
      for (let i = -r; i <= r; i++) {
        let yy = y + i;
        if (yy < 0 || yy >= h) { if (edge === 'zero') continue; yy = yy < 0 ? 0 : h - 1; }
        const q = 3 * (yy * w + x), k = kern[i + r];
        a += tmp[q] * k; b += tmp[q + 1] * k; c += tmp[q + 2] * k;
      }
      const o = 3 * (y * w + x);
      out[o] = a; out[o + 1] = b; out[o + 2] = c;
    }
  }
  return out;
}

/**
 * Premultiplied linear RGBA of an item, box-averaged to about `pxPerMmOut`
 * (a mipmap level, so sampling it at the working resolution does not alias).
 * @returns {{w, h, f, data: Float32Array}}  f = crop px per level px
 */
export function itemLevel(item, pxPerMmOut, LUT) {
  const f = Math.max(1, item.pxPerMm / pxPerMmOut);
  const w = Math.max(1, Math.ceil(item.w / f)), h = Math.max(1, Math.ceil(item.h / f));
  const acc = new Float32Array(w * h * 4), wt = new Float32Array(w * h);
  for (let y = 0; y < item.h; y++) {
    const ly = Math.min(h - 1, Math.floor(y / f));
    for (let x = 0; x < item.w; x++) {
      const lx = Math.min(w - 1, Math.floor(x / f));
      const p = y * item.w + x, o = ly * w + lx;
      wt[o]++;
      if (!item.mask[p]) continue;
      acc[4 * o] += LUT[item.rgba[4 * p]]; acc[4 * o + 1] += LUT[item.rgba[4 * p + 1]]; acc[4 * o + 2] += LUT[item.rgba[4 * p + 2]];
      acc[4 * o + 3] += 1;
    }
  }
  for (let o = 0; o < w * h; o++) if (wt[o]) for (let c = 0; c < 4; c++) acc[4 * o + c] /= wt[o];
  return { w, h, f, data: acc };
}

/**
 * The scorer: holds the blurred render at both scales and the per-pixel error,
 * and evaluates or commits changes (stamps added or taken away).
 * @param {{w, h, lin: Float32Array}} target  linear RGB at the working resolution
 */
export function createScorer({ target, mmPerPx, bgLin, sigmaCpx, sigmaFpx, wL, wC, weights = null }) {
  const { w, h } = target, n = w * h;
  const kerns = [gaussKernel(sigmaCpx), gaussKernel(sigmaFpx)];
  const alpha = [1, ALPHA_FINE];
  const TL = [0, 1].map((s) => {
    const b = blur3(target.lin, w, h, kerns[s], 'replicate');
    const lab = new Float32Array(3 * n);
    for (let p = 0; p < n; p++) {
      const [L, a, bb] = rgbToOKLab(Math.max(0, b[3 * p]), Math.max(0, b[3 * p + 1]), Math.max(0, b[3 * p + 2]));
      lab[3 * p] = L; lab[3 * p + 1] = a; lab[3 * p + 2] = bb;
    }
    return lab;
  });
  const B = [new Float32Array(3 * n), new Float32Array(3 * n)];
  const E = [new Float32Array(n), new Float32Array(n)];
  const total = [0, 0];

  const err = (s, p, r, g, b) => {
    if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const T = TL[s], o = 3 * p;
    const dL = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * q - T[o];
    const da = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * q - T[o + 1];
    const db = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * q - T[o + 2];
    const e = wL * dL * dL + wC * (da * da + db * db);
    return weights ? e * weights[p] : e;
  };

  function reset() {
    for (let s = 0; s < 2; s++) {
      total[s] = 0;
      for (let p = 0; p < n; p++) {
        B[s][3 * p] = bgLin[0]; B[s][3 * p + 1] = bgLin[1]; B[s][3 * p + 2] = bgLin[2];
        E[s][p] = err(s, p, bgLin[0], bgLin[1], bgLin[2]);
        total[s] += E[s][p];
      }
    }
  }
  reset();

  /**
   * One (item, turn)'s stamps: the unblurred Δ = α·(color − bg) rasterized at
   * the working resolution with the item's centroid on a pixel corner, then
   * blurred at each scale with zero padding.
   */
  function makeStamp(item, level, k, step) {
    const th = poseTheta(item, k, step), c = Math.cos(th), s = Math.sin(th);
    const Rmm = Math.hypot(Math.max(item.cx, item.w - item.cx), Math.max(item.cy, item.h - item.cy)) / item.pxPerMm;
    const R = Math.ceil(Rmm / mmPerPx) + 1;
    const out = [];
    const sz = 2 * R;
    const base = new Float32Array(3 * sz * sz);
    let any = false;
    const toLevel = item.pxPerMm / level.f;   // level px per mm
    for (let v = 0; v < sz; v++) {
      for (let u = 0; u < sz; u++) {
        const X = (u - R + 0.5) * mmPerPx, Y = (v - R + 0.5) * mmPerPx;
        const lu = c * X + s * Y, lv = -s * X + c * Y;      // item-local mm
        const fx = (item.cx / level.f) + lu * toLevel - 0.5, fy = (item.cy / level.f) + lv * toLevel - 0.5;
        const ix = Math.floor(fx), iy = Math.floor(fy);
        if (ix < -1 || iy < -1 || ix >= level.w || iy >= level.h) continue;
        const tx = fx - ix, ty = fy - iy;
        let r = 0, g = 0, b = 0, a = 0;
        for (let j = 0; j < 2; j++) {
          const yy = iy + j;
          if (yy < 0 || yy >= level.h) continue;
          const wy = j ? ty : 1 - ty;
          for (let i = 0; i < 2; i++) {
            const xx = ix + i;
            if (xx < 0 || xx >= level.w) continue;
            const wgt = wy * (i ? tx : 1 - tx), q = 4 * (yy * level.w + xx);
            r += wgt * level.data[q]; g += wgt * level.data[q + 1]; b += wgt * level.data[q + 2]; a += wgt * level.data[q + 3];
          }
        }
        if (a <= 0) continue;
        any = true;
        const o = 3 * (v * sz + u);
        base[o] = r - a * bgLin[0]; base[o + 1] = g - a * bgLin[1]; base[o + 2] = b - a * bgLin[2];
      }
    }
    for (let sc = 0; sc < 2; sc++) {
      const pad = kerns[sc] ? (kerns[sc].length - 1) / 2 : 0;
      const W = sz + 2 * pad;
      const big = new Float32Array(3 * W * W);
      for (let v = 0; v < sz; v++) big.set(base.subarray(3 * v * sz, 3 * (v + 1) * sz), 3 * ((v + pad) * W + pad));
      out.push({ x0: -R - pad, y0: -R - pad, w: W, h: W, K: any ? blur3(big, W, W, kerns[sc], 'zero') : big });
    }
    return out;
  }

  let scratch = new Float32Array(3 * 4096);

  /**
   * Evaluate (commit = false) or apply (commit = true) a set of stamp changes.
   * @param {Array<{st: object[], px: number, py: number, sign: 1|-1}>} changes  px, py: the working-pixel anchor
   * @returns {number} the change in J
   */
  function change(changes, commit) {
    let dJ = 0;
    for (let s = 0; s < 2; s++) {
      // group changes whose windows overlap; separate groups touch separate pixels
      const rects = changes.map((c) => {
        const st = c.st[s];
        return { c, x0: c.px + st.x0, y0: c.py + st.y0, x1: c.px + st.x0 + st.w, y1: c.py + st.y0 + st.h };
      });
      const groups = [];
      for (const r of rects) {
        let g = { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, list: [r] };
        for (let i = groups.length - 1; i >= 0; i--) {
          const o = groups[i];
          if (o.x0 < g.x1 && g.x0 < o.x1 && o.y0 < g.y1 && g.y0 < o.y1) {
            g = { x0: Math.min(o.x0, g.x0), y0: Math.min(o.y0, g.y0), x1: Math.max(o.x1, g.x1), y1: Math.max(o.y1, g.y1), list: o.list.concat(g.list) };
            groups.splice(i, 1);
          }
        }
        groups.push(g);
      }
      let d = 0;
      for (const g of groups) {
        const x0 = Math.max(0, g.x0), y0 = Math.max(0, g.y0), x1 = Math.min(w, g.x1), y1 = Math.min(h, g.y1);
        if (x1 <= x0 || y1 <= y0) continue;
        const gw = x1 - x0, gh = y1 - y0;
        if (scratch.length < 3 * gw * gh) scratch = new Float32Array(3 * gw * gh * 2);
        const acc = scratch;
        acc.fill(0, 0, 3 * gw * gh);
        for (const r of g.list) {
          const st = r.c.st[s], sg = r.c.sign, K = st.K;
          const ax0 = Math.max(x0, r.x0), ay0 = Math.max(y0, r.y0), ax1 = Math.min(x1, r.x1), ay1 = Math.min(y1, r.y1);
          for (let y = ay0; y < ay1; y++) {
            let q = 3 * ((y - r.y0) * st.w + (ax0 - r.x0)), o = 3 * ((y - y0) * gw + (ax0 - x0));
            for (let x = ax0; x < ax1; x++, q += 3, o += 3) {
              acc[o] += sg * K[q]; acc[o + 1] += sg * K[q + 1]; acc[o + 2] += sg * K[q + 2];
            }
          }
        }
        const Bs = B[s], Es = E[s];
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const o = 3 * ((y - y0) * gw + (x - x0));
            const a0 = acc[o], a1 = acc[o + 1], a2 = acc[o + 2];
            if (a0 === 0 && a1 === 0 && a2 === 0) continue;
            const p = y * w + x;
            const r = Bs[3 * p] + a0, gg = Bs[3 * p + 1] + a1, b = Bs[3 * p + 2] + a2;
            const e = err(s, p, r, gg, b);
            d += e - Es[p];
            if (commit) { Bs[3 * p] = r; Bs[3 * p + 1] = gg; Bs[3 * p + 2] = b; Es[p] = e; }
          }
        }
      }
      if (commit) total[s] += d;
      dJ += (alpha[s] * d) / n;
    }
    return dJ;
  }

  /** Recompute the error totals from the per-pixel errors (float drift after many commits). */
  function resum() {
    for (let s = 0; s < 2; s++) { let t = 0; for (let p = 0; p < n; p++) t += E[s][p]; total[s] = t; }
  }

  return {
    w, h, n, mmPerPx, bgLin, wL, wC,
    makeStamp, reset, resum,
    evaluate: (changes) => change(changes, false),
    commit: (changes) => change(changes, true),
    J: () => (alpha[0] * total[0] + alpha[1] * total[1]) / n,
    /** RMS ΔE (OKLab × 100) at the coarse scale: the number shown to people. */
    rmsDE: () => 100 * Math.sqrt(Math.max(0, total[0]) / n),
    errMap: () => Float32Array.from(E[0]),
    targetLab: TL,
    blurred: B,
    /** The pixel error of the coarse target against a color (lab), for gain maps. */
    errAgainst: (p, lab) => {
      const T = TL[0], o = 3 * p;
      const dL = lab[0] - T[o], da = lab[1] - T[o + 1], db = lab[2] - T[o + 2];
      const e = wL * dL * dL + wC * (da * da + db * db);
      return weights ? e * weights[p] : e;
    },
    errAt: (p) => E[0][p],
  };
}

/** A 3-channel linear float image as encoded RGBA bytes, for previews. */
export function linToRGBA(lin, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    for (let c = 0; c < 3; c++) out[4 * p + c] = Math.round(255 * toEncoded(lin[3 * p + c]));
    out[4 * p + 3] = 255;
  }
  return out;
}
