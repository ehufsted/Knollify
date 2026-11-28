// Step 2: the canvas and the target picture, and the Target view (the whole
// picture with the crop the canvas takes from it: drag to move, scroll to zoom).

import { app, $, loadImage, readAsDataURL, setSeg, bindRange, canvasFromRGBA } from './state.js';
import { registerView, paint, setView } from './views.js';
import { cropWindow, renderTarget, coverage, suggestSize, LOW_COVERAGE, ADJUST_DEFAULTS, CROP_DEFAULT } from '../core/target.js';
import { suggestCanvasColor } from '../core/background.js';
import { matchWeights } from '../core/score.js';
import { inventoryArea } from '../core/items.js';
import { fitProfile, applyFit, FIT_DEFAULT } from '../core/fit.js';
import { hexToLinear } from '../core/color.js';
import { toMm, fromMm, lenText } from '../core/units.js';

const S = app.state;
export const TARGET_SAMPLES = { monalisa: 'Mona Lisa', starryNight: 'Starry Night', rhino: 'Rhino' };

// ------------------------------------------------------------------ the prepared target
const prepCache = new Map();   // key -> image, for the few sizes asked for
let profileKey = '', profile = null;

/** The share of the canvas the objects can cover, for the fit and the color suggestion. */
const coverShare = () => Math.min(0.8, coverage(inventoryArea(S.items), S.canvas.widthMm, S.canvas.heightMm) * 0.85);

/** What the usable objects and the canvas can make (core/fit.js), cached. */
function currentProfile() {
  const items = S.items.filter((t) => !t.excluded);
  if (!items.length) return null;
  const key = JSON.stringify([items.map((t) => `${t.id}:${t.qty}:${t.areaMm2.toFixed(2)}`).join(','), S.canvas.bgHex, S.canvas.widthMm, S.canvas.heightMm]);
  if (key !== profileKey) { profile = fitProfile(items, hexToLinear(S.canvas.bgHex)); profileKey = key; }
  return profile;
}

/**
 * The cropped, adjusted target at about `px` on its long side, fitted to the
 * objects (Fit to objects) unless `fit` is false. Cached for the current settings.
 */
export function preparedTarget(px = 720, fit = true) {
  if (!S.target.rgba) return null;
  const W = S.canvas.widthMm, H = S.canvas.heightMm;
  const prof = fit && S.target.fit.mode !== 'off' ? currentProfile() : null;
  const key = JSON.stringify([px, W, H, S.target.crop, S.target.adjust, S.target.name, prof ? [S.target.fit, profileKey] : null]);
  let img = prepCache.get(px + (fit ? 'f' : ''));
  if (!img || img.key !== key) {
    const win = cropWindow(S.target.rgba.width, S.target.rgba.height, W, H, S.target.crop);
    const k = px / Math.max(W, H);
    const w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
    img = renderTarget(S.target.rgba, win, w, h, S.target.adjust, W / w);
    if (prof) img = applyFit(img, prof, S.target.fit);
    img.canvas = canvasFromRGBA(img);
    img.key = key;
    prepCache.set(px + (fit ? 'f' : ''), img);
  }
  return img;
}

export async function setTargetFile(file) {
  const dataURL = await readAsDataURL(file);
  await setTarget({ kind: 'file', name: file.name, dataURL }, file.name.replace(/\.[^.]+$/, ''));
}

export async function setTarget(src, name, keepCrop = false) {
  const url = src.kind === 'sample' ? `assets/${src.name}.jpg` : src.dataURL;
  const rgba = await loadImage(url, 2400);
  S.target.src = src; S.target.name = name; S.target.rgba = rgba; S.target.canvas = canvasFromRGBA(rgba);
  if (!keepCrop) {
    S.target.crop = { ...CROP_DEFAULT };
    S.target.fit = S.target.fit || { ...FIT_DEFAULT };
    // a new picture reshapes the canvas to its proportions, keeping the canvas's area
    const area = S.canvas.widthMm * S.canvas.heightMm, aspect = rgba.width / rgba.height;
    S.canvas.widthMm = Math.round(Math.sqrt(area * aspect));
    S.canvas.heightMm = Math.round(Math.sqrt(area / aspect));
  }
  app.on.markDirty();
  app.on.layoutStale();
  refresh();
  if (!keepCrop) setView('target');
}

// ------------------------------------------------------------------ panel
let ranges = {};

export function refresh() {
  for (const el of document.querySelectorAll('#secTarget .u, #secSolve .u')) el.textContent = S.units;
  setSeg('unitSeg', 'units', S.units);
  const L = (mm) => +fromMm(mm, S.units).toFixed(S.units === 'in' ? 2 : 1);
  $('canW').value = L(S.canvas.widthMm); $('canH').value = L(S.canvas.heightMm);
  $('canColor').value = S.canvas.bgHex;
  ranges.viewM.set(S.canvas.viewM);
  setSeg('matchSeg', 'm', S.settings.matching);
  $('blendRow').hidden = S.settings.matching !== 'blend';
  ranges.blend.set(S.settings.blend);
  $('fitMode').value = S.target.fit.mode;
  $('fitRow').hidden = S.target.fit.mode === 'off';
  ranges.fitS.set(S.target.fit.strength);
  ranges.adjB.set(S.target.adjust.brightness); ranges.adjC.set(S.target.adjust.contrast);
  ranges.adjS.set(S.target.adjust.saturation); ranges.adjBlur.set(S.target.adjust.blurMm);
  // fit check
  const area = inventoryArea(S.items);
  const cov = coverage(area, S.canvas.widthMm, S.canvas.heightMm);
  const fit = $('fitNote');
  if (!area) { fit.textContent = 'Once there are items, this says how much of the canvas they can cover.'; $('fitButtons').hidden = true; }
  else {
    const sug = suggestSize(area, S.canvas.widthMm, S.canvas.heightMm, 0.5);
    fit.innerHTML = `Your items can cover about <b class="${cov < LOW_COVERAGE ? 'warn' : ''}">${Math.round(cov * 100)}%</b> of this canvas` +
      (cov < LOW_COVERAGE ? ': the picture will be sparse. Consider a smaller canvas.' : cov > 0.75 ? ': they will not all fit (packed objects leave gaps). Consider a larger canvas.' : '.');
    const near = Math.abs(sug.W - S.canvas.widthMm) / S.canvas.widthMm < 0.04;
    $('fitButtons').hidden = near;
    $('useSuggested').textContent = `Use ${lenText(sug.W, S.units, S.units === 'in' ? 1 : 0)} × ${lenText(sug.H, S.units, S.units === 'in' ? 1 : 0)} (about 50% covered)`;
  }
}

function changed(stale = true) {
  app.on.markDirty();
  if (stale) app.on.layoutStale();
  refresh();
  paint();
}

/** Suggest the canvas color (core/background.js) from the prepared target and the items' mean colors. */
function suggestColor() {
  const t = preparedTarget(160, false);    // the picture as wanted, not as fitted to the current canvas
  if (!t) { app.on.setStatus('add a target first', 'warn'); return; }
  const items = S.items.filter((x) => !x.excluded);
  if (!items.length) { app.on.setStatus('add items first', 'warn'); return; }
  const lins = [];
  for (const it of items) for (let q = 0; q < (it.qty || 1); q++) lins.push(it.meanLin);
  const r = suggestCanvasColor(t, lins, coverShare(), matchWeights(S.settings.matching, S.settings.blend));
  const before = r.costOf(S.canvas.bgHex);
  const gain = before > 0 ? Math.round(100 * (1 - r.cost / before)) : 0;
  $('colorNote').textContent = gain > 0
    ? `Suggested ${r.hex}: about ${gain}% less error than ${S.canvas.bgHex}, by a quick estimate. Undo by picking the old color.`
    : `${S.canvas.bgHex} is already about as good as it gets for these items.`;
  if (gain > 0) { S.canvas.bgHex = r.hex; changed(); }
}

// ------------------------------------------------------------------ Target view
let dragFrom = null;

registerView('target', {
  empty: () => (S.target.rgba ? '' : '<h2>Choose a target picture</h2><p>The picture your objects should make. Simple, bold pictures with big shapes work best: about a hundred objects cannot draw fine detail.</p>'),
  size: () => ({ w: S.target.rgba.width, h: S.target.rgba.height }),
  hint: () => 'Drag to move the crop, scroll to zoom it. The canvas size sets its shape.',
  paint(ctx, k) {
    const t = S.target;
    ctx.drawImage(t.canvas, 0, 0, t.rgba.width * k, t.rgba.height * k);
    const win = cropWindow(t.rgba.width, t.rgba.height, S.canvas.widthMm, S.canvas.heightMm, t.crop);
    ctx.fillStyle = '#000a';
    ctx.beginPath();
    ctx.rect(0, 0, t.rgba.width * k, t.rgba.height * k);
    ctx.rect(win.x * k, win.y * k, win.w * k, win.h * k);
    ctx.fill('evenodd');
    // the adjusted crop, drawn into its window
    const prep = preparedTarget(360);   // smaller here: the fit is redone on every move of the crop
    ctx.drawImage(prep.canvas, win.x * k, win.y * k, win.w * k, win.h * k);
    ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = 2;
    ctx.strokeRect(win.x * k, win.y * k, win.w * k, win.h * k);
  },
  down(x, y) { dragFrom = [x, y, { ...S.target.crop }]; },
  move(x, y) {
    if (!dragFrom) return;
    const t = S.target.rgba;
    const c = dragFrom[2];
    S.target.crop = { ...c, cx: Math.max(0, Math.min(1, c.cx + (x - dragFrom[0]) / t.width)), cy: Math.max(0, Math.min(1, c.cy + (y - dragFrom[1]) / t.height)) };
    // keep the centre where the window can actually go
    const win = cropWindow(t.width, t.height, S.canvas.widthMm, S.canvas.heightMm, S.target.crop);
    S.target.crop.cx = (win.x + win.w / 2) / t.width; S.target.crop.cy = (win.y + win.h / 2) / t.height;
    paint();
  },
  up() { if (dragFrom) { dragFrom = null; changed(); } },
  wheel(x, y, ev) {
    const c = S.target.crop;
    c.zoom = Math.max(1, Math.min(12, c.zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1)));
    changed();
  },
});

// ------------------------------------------------------------------ binding
export function init() {
  const drop = $('targetDrop'), file = $('targetFile');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) setTargetFile(f).catch((err) => app.on.setStatus(err.message, 'bad'));
  });
  file.addEventListener('change', () => { if (file.files[0]) setTargetFile(file.files[0]).catch((err) => app.on.setStatus(err.message, 'bad')); file.value = ''; });
  $('targetSamples').innerHTML = Object.entries(TARGET_SAMPLES).map(([k, v]) => `<button data-t="${k}">${v}</button>`).join('');
  for (const b of $('targetSamples').querySelectorAll('button')) b.addEventListener('click', () => setTarget({ kind: 'sample', name: b.dataset.t }, TARGET_SAMPLES[b.dataset.t]).catch((e) => app.on.setStatus(e.message, 'bad')));

  for (const b of $('unitSeg').querySelectorAll('button')) b.addEventListener('click', () => {
    S.units = b.dataset.units;
    app.on.markDirty();
    app.on.refreshAll();
  });
  const len = (id, key) => $(id).addEventListener('change', () => {
    const v = toMm(+$(id).value, S.units);
    if (v >= 20) { S.canvas[key] = v; changed(); } else refresh();
  });
  len('canW', 'widthMm'); len('canH', 'heightMm');
  $('useSuggested').addEventListener('click', () => {
    const s = suggestSize(inventoryArea(S.items), S.canvas.widthMm, S.canvas.heightMm, 0.5);
    S.canvas.widthMm = s.W; S.canvas.heightMm = s.H;
    changed();
  });
  $('canColor').addEventListener('input', () => { S.canvas.bgHex = $('canColor').value; changed(); });
  $('suggestColor').addEventListener('click', suggestColor);
  ranges.viewM = bindRange('viewM', (v) => `${v} m`, (v) => { S.canvas.viewM = v; changed(); });
  for (const b of $('matchSeg').querySelectorAll('button')) b.addEventListener('click', () => { S.settings.matching = b.dataset.m; changed(); });
  ranges.blend = bindRange('blend', (v) => v.toFixed(2), (v) => { S.settings.blend = v; changed(); });
  $('fitMode').addEventListener('change', () => { S.target.fit = { ...S.target.fit, mode: $('fitMode').value }; changed(); });
  ranges.fitS = bindRange('fitS', (v) => `${Math.round(v * 100)}%`, (v) => { S.target.fit = { ...S.target.fit, strength: v }; changed(); });
  ranges.adjB = bindRange('adjB', (v) => v.toFixed(2), (v) => { S.target.adjust.brightness = v; changed(); });
  ranges.adjC = bindRange('adjC', (v) => v.toFixed(2), (v) => { S.target.adjust.contrast = v; changed(); });
  ranges.adjS = bindRange('adjS', (v) => v.toFixed(2), (v) => { S.target.adjust.saturation = v; changed(); });
  ranges.adjBlur = bindRange('adjBlur', (v) => `${v} mm`, (v) => { S.target.adjust.blurMm = v; changed(); });
  $('resetCrop').addEventListener('click', () => { S.target.crop = { ...CROP_DEFAULT }; changed(); });
  $('resetAdjust').addEventListener('click', () => { S.target.adjust = { ...ADJUST_DEFAULTS }; S.target.fit = { ...FIT_DEFAULT }; changed(); });
}
