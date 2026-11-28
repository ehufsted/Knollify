// The app's one state object, and the small DOM helpers every UI module uses.
// The UI is split by step (inventory.js, target.js, arrange.js, output.js,
// views.js); they share `app` instead of importing each other, and call one
// another through `app.on` hooks that app.js wires up.
//
// LENGTHS ARE HELD IN mm. Every length field (class "len") shows its value in
// the chosen units; switching units only rewrites what the fields display.

import { CANVAS_DEFAULTS, SETTINGS_DEFAULTS } from '../core/project.js';
import { ADJUST_DEFAULTS, CROP_DEFAULT } from '../core/target.js';
import { FIT_DEFAULT } from '../core/fit.js';

export const $ = (id) => document.getElementById(id);

export const app = {
  state: {
    name: 'Untitled',
    units: 'mm',
    photos: [],         // see inventory.js: {id, name, short, src, calib, seg, wb, rgba, rect, pxPerMm, ...}
    activePhoto: null,
    items: [],          // core/items.js items, in photo order
    selection: new Set(),
    target: { src: null, name: '', rgba: null, crop: { ...CROP_DEFAULT }, adjust: { ...ADJUST_DEFAULTS }, fit: { ...FIT_DEFAULT } },
    canvas: { ...CANVAS_DEFAULTS },
    settings: { ...SETTINGS_DEFAULTS },
    layout: null,       // {placements, snap, extras, stale, made: {...settings}} once arranged
    view: 'photo',
    dirty: false,
    fileHandle: null,   // File System Access handle, where the browser has one
    fileName: null,
  },
  // filled in by app.js: paint, refreshInventory, refreshTarget, refreshArrange, refreshOutput, markDirty, setStatus, layoutStale
  on: {},
  itemCanvas: new Map(),   // item id -> canvas of its cutout (as photographed)
};
window.knollify = app;     // for driving the app from DevTools / the CDP harness

let uid = 0;
export const newId = (prefix) => `${prefix}${Date.now().toString(36)}${(uid++).toString(36)}`;

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** A canvas holding RGBA pixels. */
export function canvasFromRGBA(rgba) {
  const c = document.createElement('canvas');
  c.width = rgba.width; c.height = rgba.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.width, rgba.height), 0, 0);
  return c;
}

/** Pixels from an image URL, the longest side capped at maxDim. */
export function loadImage(url, maxDim = 6000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * s)), h = Math.max(1, Math.round(img.naturalHeight * s));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      resolve({ width: w, height: h, data: ctx.getImageData(0, 0, w, h).data, scaled: s });
    };
    img.onerror = () => reject(new Error('could not read that image'));
    img.src = url;
  });
}

export const readAsDataURL = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('could not read the file'));
  r.readAsDataURL(file);
});

export const readAsBytes = (file) => file.arrayBuffer().then((b) => new Uint8Array(b));

export function dataURLBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Trigger a download of text or a Blob. */
export function download(content, filename, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Bind a range input to its "...Val" readout. */
export function bindRange(id, fmt, onInput) {
  const el = $(id), out = $(`${id}Val`);
  const show = () => { if (out) out.textContent = fmt(+el.value); };
  el.addEventListener('input', () => { show(); onInput(+el.value); });
  show();
  return { set(v) { el.value = v; show(); } };
}

/** Segmented buttons: pressed state follows `value`. */
export function setSeg(id, attr, value) {
  for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset[attr] === value));
}
