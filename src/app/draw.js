// Drawing a layout: the canvas color, then every placed item's own cutout,
// turned and placed. Shared by the Layout and Compare views, the PNG export
// and the build guide's preview, so they all show the same picture.

import { app } from './state.js';

/** The cutout canvas of an item (made once). */
export function itemCanvas(item) {
  let c = app.itemCanvas.get(item.id);
  if (!c || c._src !== item.rgba) {
    c = document.createElement('canvas');
    c.width = item.w; c.height = item.h;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(item.rgba), item.w, item.h), 0, 0);
    c._src = item.rgba;
    app.itemCanvas.set(item.id, c);
  }
  return c;
}

/**
 * Paint the layout into ctx at k px per mm (ctx already positioned at the
 * canvas's top-left).
 * @param {object[]} placements  [{id, x, y, rotDeg}]
 * @param {Map} byId  item id -> item
 */
export function drawLayout(ctx, placements, byId, W, H, bgHex, k, opts = {}) {
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, W * k, H * k);
  ctx.imageSmoothingQuality = 'high';
  for (const p of placements) {
    const it = byId.get(p.id);
    if (!it) continue;
    ctx.save();
    ctx.translate(p.x * k, p.y * k);
    ctx.rotate((p.rotDeg * Math.PI) / 180);
    const s = k / it.pxPerMm;
    ctx.drawImage(itemCanvas(it), -it.cx * s, -it.cy * s, it.w * s, it.h * s);
    ctx.restore();
  }
  if (opts.numbers) {
    ctx.font = `600 ${Math.max(9, 3.2 * k)}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const p of placements) {
      if (!p.num) continue;
      const r = Math.max(7, 2.6 * k);
      ctx.fillStyle = '#ffffffd8'; ctx.beginPath(); ctx.arc(p.x * k, p.y * k, r, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = '#000'; ctx.fillText(String(p.num), p.x * k, p.y * k + 0.5);
    }
  }
}

/** The layout as a standalone canvas, longest side `px`. */
export function layoutCanvas(placements, byId, W, H, bgHex, px, opts) {
  const k = px / Math.max(W, H);
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  drawLayout(c.getContext('2d'), placements, byId, W, H, bgHex, k, opts);
  return c;
}
