// The target: the picture the layout should look like, cropped to the canvas
// and adjusted.
//
// CROP. The canvas's aspect is fixed by its size, so the target is cut to that
// aspect: by default the largest centred window (the image covers the canvas,
// never stretched), moved by its centre (cx, cy in 0..1 of the image) and
// narrowed by `zoom` (1 = largest).
//
// ADJUSTMENTS, applied in this order to the cropped pixels: brightness (a
// multiplier in linear light), contrast (about mid-grey, on encoded values),
// saturation (toward or away from each pixel's own luminance), then a blur
// in mm. Simplifying the target is often worth more than any solver setting:
// about a hundred objects cannot draw fine detail.
//
// FIT. Items can only cover so much of a canvas; `coverage` is their total
// area over the canvas's, and `suggestSize` scales the canvas (keeping its
// aspect) so they would cover a chosen share.

import { LINEAR_LUT, toEncoded, luminance } from './color.js';
import { blur3 } from './score.js';

export const ADJUST_DEFAULTS = { brightness: 1, contrast: 1, saturation: 1, blurMm: 0 };
export const CROP_DEFAULT = { cx: 0.5, cy: 0.5, zoom: 1 };

/** The source window (image px) for a canvas of W × H mm. */
export function cropWindow(imgW, imgH, W, H, crop = CROP_DEFAULT) {
  const aspect = W / H;
  let w = imgW, h = imgW / aspect;
  if (h > imgH) { h = imgH; w = imgH * aspect; }
  const z = Math.max(1, crop.zoom || 1);
  w /= z; h /= z;
  const x = Math.max(0, Math.min(imgW - w, (crop.cx ?? 0.5) * imgW - w / 2));
  const y = Math.max(0, Math.min(imgH - h, (crop.cy ?? 0.5) * imgH - h / 2));
  return { x, y, w, h };
}

/**
 * The prepared target: the crop window area-averaged to outW × outH (in linear
 * light), then adjusted. Encoded RGBA out.
 */
export function renderTarget(rgba, win, outW, outH, adjust = ADJUST_DEFAULTS, mmPerPx = 1) {
  const a = { ...ADJUST_DEFAULTS, ...adjust };
  const { width: sw, data } = rgba;
  const lin = new Float32Array(3 * outW * outH);
  const sx = win.w / outW, sy = win.h / outH;
  for (let y = 0; y < outH; y++) {
    const y0 = win.y + y * sy, y1 = y0 + sy;
    for (let x = 0; x < outW; x++) {
      const x0 = win.x + x * sx, x1 = x0 + sx;
      let r = 0, g = 0, b = 0, ws = 0;
      for (let iy = Math.floor(y0); iy < Math.ceil(y1); iy++) {
        const wy = Math.min(iy + 1, y1) - Math.max(iy, y0);
        if (wy <= 0 || iy >= rgba.height) continue;
        for (let ix = Math.floor(x0); ix < Math.ceil(x1); ix++) {
          const wgt = wy * (Math.min(ix + 1, x1) - Math.max(ix, x0));
          if (wgt <= 0 || ix >= sw) continue;
          const q = 4 * (iy * sw + ix);
          r += wgt * LINEAR_LUT[data[q]]; g += wgt * LINEAR_LUT[data[q + 1]]; b += wgt * LINEAR_LUT[data[q + 2]];
          ws += wgt;
        }
      }
      const o = 3 * (y * outW + x);
      if (ws > 0) { lin[o] = r / ws; lin[o + 1] = g / ws; lin[o + 2] = b / ws; }
    }
  }
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  for (let p = 0; p < outW * outH; p++) {
    let r = lin[3 * p] * a.brightness, g = lin[3 * p + 1] * a.brightness, b = lin[3 * p + 2] * a.brightness;
    if (a.contrast !== 1) {
      const c = (v) => {
        const e = (toEncoded(clamp(v)) - 0.5) * a.contrast + 0.5;
        const ee = clamp(e);
        return ee <= 0.04045 ? ee / 12.92 : Math.pow((ee + 0.055) / 1.055, 2.4);
      };
      r = c(r); g = c(g); b = c(b);
    }
    if (a.saturation !== 1) {
      const Y = luminance(r, g, b);
      r = Y + a.saturation * (r - Y); g = Y + a.saturation * (g - Y); b = Y + a.saturation * (b - Y);
    }
    lin[3 * p] = clamp(r); lin[3 * p + 1] = clamp(g); lin[3 * p + 2] = clamp(b);
  }
  let out = lin;
  if (a.blurMm > 0) {
    const sigma = a.blurMm / mmPerPx;
    const r = Math.ceil(3 * sigma);
    if (r >= 1) {
      const k = new Float32Array(2 * r + 1);
      let s = 0;
      for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
      for (let i = 0; i < k.length; i++) k[i] /= s;
      out = blur3(lin, outW, outH, k, 'replicate');
    }
  }
  const res = new Uint8ClampedArray(4 * outW * outH);
  for (let p = 0; p < outW * outH; p++) {
    for (let c = 0; c < 3; c++) res[4 * p + c] = Math.round(255 * toEncoded(out[3 * p + c]));
    res[4 * p + 3] = 255;
  }
  return { width: outW, height: outH, data: res };
}

export const coverage = (itemsArea, W, H) => (W > 0 && H > 0 ? itemsArea / (W * H) : 0);

/** The canvas, same aspect, on which the items would cover `share` of it. */
export function suggestSize(itemsArea, W, H, share = 0.5) {
  const k = Math.sqrt(itemsArea / (share * W * H));
  return { W: Math.round(W * k), H: Math.round(H * k) };
}

export const LOW_COVERAGE = 0.3;
