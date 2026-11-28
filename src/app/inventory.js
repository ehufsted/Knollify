// Step 1: inventory photos -> items, and the Photo and Items views.
//
// A photo record:
//   { id, name, short (a letter, for item names), src, calib, seg, wb,
//     rgba (as loaded), dpiFromFile,
//     -- after detection --
//     rect (rectified, white-balanced), rectCanvas, pxPerMm, Wmm, Hmm,
//     bgHex (measured), gains, corners (markers found / corners used),
//     status: 'new' | 'working' | 'ready' | 'error', message, edited }
//
// Detection runs in photoWorker.js. It runs by itself only when the scale is
// certain (a sample, or a scan that states its DPI); otherwise the user sets
// the scale and presses Detect. Re-detecting replaces that photo's items, so
// if any were fixed by hand the user is asked first.

import { app, $, escapeHtml, newId, loadImage, readAsDataURL, readAsBytes, dataURLBytes, setSeg, bindRange } from './state.js';
import { registerView, paint, setView, tip } from './views.js';
import { itemCanvas } from './draw.js';
import { readDpi, SCAN_MIN_DPI } from '../core/imagemeta.js';
import { synthPhoto, SAMPLES } from '../core/synth.js';
import { CALIB_DEFAULT, WB_DEFAULT } from '../core/project.js';
import { SEG_DEFAULTS } from '../core/segment.js';
import { mergeItems, splitItem, itemOutline, inventoryArea, inventoryNumbers } from '../core/items.js';
import { flagSizes } from '../core/segment.js';
import { markerSheetHTML } from '../core/markers.js';
import { PAPERS } from '../core/guide.js';
import { toMm, fromMm, areaText, lenText } from '../core/units.js';
import { normalizeHex, toLinear } from '../core/color.js';

const S = app.state;
let worker = null, jobId = 0;
const pending = new Map();   // jobId -> {resolve, reject}

function spawn() {
  worker = new Worker(new URL('../photoWorker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const m = ev.data, p = pending.get(m.jobId);
    if (!p) return;
    pending.delete(m.jobId);
    if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
  };
  worker.onerror = (e) => app.on.setStatus(`photo worker: ${e.message}`, 'bad');
}

function job(msg) {
  const id = ++jobId;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ ...msg, jobId: id }); });
}

/**
 * Every usable item's inventory number (reading order, photo by photo): the
 * one number it has everywhere. With the guide's "Unused items" unticked and a
 * layout made, only the placed items are numbered, so the app's views match
 * the printout.
 */
export function invNumbers() {
  const only = !S.settings.guideUnused && S.layout && S.layout.placements.length ? new Set(S.layout.placements.map((p) => p.id)) : null;
  return inventoryNumbers(S.items, S.photos.map((p) => p.id), only);
}

/** '#12 blue button', '#12', 'excluded', or 'not used' (unnumbered because the guide leaves unused items out). */
export function itemLabel(it, nums = invNumbers()) {
  const n = nums.get(it.id);
  return `${n ? `#${n}` : it.excluded ? 'excluded' : 'not used'}${it.name ? ` ${it.name}` : ''}`;
}

export const activePhoto = () => S.photos.find((p) => p.id === S.activePhoto) || null;
const letter = (i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');

// ------------------------------------------------------------------ adding photos
function newPhoto(name, src, rgba) {
  const p = {
    id: newId('p'), name, short: letter(S.photos.length), src, rgba,
    calib: CALIB_DEFAULT(), seg: { ...SEG_DEFAULTS }, wb: WB_DEFAULT(),
    status: 'new', message: '', edited: false, dpiFromFile: null,
  };
  return p;
}

export async function addPhotoFile(file) {
  app.on.setStatus(`reading ${file.name}…`);
  const [dataURL, bytes] = await Promise.all([readAsDataURL(file), readAsBytes(file)]);
  const rgba = await loadImage(dataURL);
  const p = newPhoto(file.name.replace(/\.[^.]+$/, ''), { kind: 'file', name: file.name, dataURL }, rgba);
  const dpi = readDpi(bytes);
  p.dpiFromFile = dpi;
  if (dpi && dpi >= SCAN_MIN_DPI) {
    p.calib.method = 'scale'; p.calib.scale = { kind: 'dpi', dpi: dpi * rgba.scaled, widthMm: (rgba.width / (dpi * rgba.scaled)) * 25.4 };
  } else {
    p.calib.scale.widthMm = 600;
    p.calib.corners = defaultCorners(rgba);
    // look for corner markers; if they are there, that is the method
    try {
      const r = await job({ type: 'markers', rgba: { width: rgba.width, height: rgba.height, data: rgba.data } });
      if (r.corners) { p.calib.method = 'markers'; p.calib.corners = r.corners; p.message = 'Corner markers found. Enter the measured spacing between their centre dots, then Detect items.'; }
      else { p.calib.method = 'corners'; p.message = 'Drag the four handles to the corners of the background and enter its size (or choose Scale only), then Detect items.'; }
    } catch { p.calib.method = 'corners'; }
  }
  S.photos.push(p);
  S.activePhoto = p.id;
  app.on.markDirty();
  refresh();
  setView('photo');
  if (p.calib.method === 'scale') await detect(p);
  else app.on.setStatus('set the scale, then Detect items');
}

export async function addSample(name, seed = 1) {
  app.on.setStatus('making a sample inventory…');
  await new Promise((r) => setTimeout(r, 20));
  const ph = synthPhoto(name, seed);
  const p = newPhoto(`Sample: ${SAMPLES[name].label}`, { kind: 'sample', name, seed }, ph.rgba);
  p.calib.method = 'scale';
  p.calib.scale = { kind: 'width', dpi: 300, widthMm: ph.widthMm };
  S.photos.push(p);
  S.activePhoto = p.id;
  app.on.markDirty();
  refresh();
  setView('photo');
  await detect(p);
}

/** Pixels for a saved photo source (used when opening a project). */
export async function photoPixels(src) {
  if (src.kind === 'sample') {
    const ph = synthPhoto(src.name, src.seed);
    return { rgba: ph.rgba, widthMm: ph.widthMm };
  }
  const rgba = await loadImage(src.dataURL);
  return { rgba, dpi: readDpi(dataURLBytes(src.dataURL)) };
}

export function photoFromProject(pp) {
  const p = newPhoto(pp.name, pp.src, null);
  Object.assign(p, { id: pp.id, calib: pp.calib, seg: pp.seg, wb: pp.wb });
  return p;
}

function defaultCorners(rgba) {
  const mx = rgba.width * 0.08, my = rgba.height * 0.08;
  return [[mx, my], [rgba.width - mx, my], [rgba.width - mx, rgba.height - my], [mx, rgba.height - my]];
}

// ------------------------------------------------------------------ detection
/**
 * Run (or re-run) detection for a photo. `keep` = saved items to cut again
 * (opening a project) instead of segmenting.
 */
export async function detect(p, keep = null) {
  if (!keep && p.edited && !window.confirm('Detect again? The fixes made by hand to this photo\'s items (merges, splits, names, quantities) will be lost.')) return;
  p.status = 'working'; p.message = '';
  refresh();
  app.on.setStatus(`detecting items in ${p.name}…`);
  try {
    const r = await job({ type: 'photo', rgba: { width: p.rgba.width, height: p.rgba.height, data: p.rgba.data }, photo: { id: p.id, short: p.short, calib: p.calib, seg: p.seg, wb: p.wb }, keep });
    Object.assign(p, { rect: r.rect, rectCanvas: null, pxPerMm: r.pxPerMm, Wmm: r.Wmm, Hmm: r.Hmm, bgHex: r.bgHex, gains: r.gains, status: 'ready', edited: !!keep });
    if (r.corners && p.calib.method === 'markers') p.calib.corners = r.corners;
    for (const it of r.items) it.outline = null;
    // detected afresh, the objects are new: new ids, so no layout can mistake them for the old ones
    if (!keep) for (const it of r.items) it.id = newId(`${p.id}-`);
    // this photo's items replace its old ones, in place
    const before = S.items.filter((t) => t.photoId !== p.id);
    const order = new Map(S.photos.map((q, i) => [q.id, i]));
    S.items = [...before, ...r.items].sort((a, b) => order.get(a.photoId) - order.get(b.photoId));
    for (const t of S.items) if (t.photoId === p.id) app.itemCanvas.delete(t.id);
    S.selection.clear();
    const warn = r.warnings.length ? ` ${r.warnings.join('; ')}.` : '';
    const flagged = r.items.filter((t) => t.flags && t.flags.length).length;
    p.message = `${r.items.length} items found${r.dropped ? `, ${r.dropped} specks ignored` : ''}${flagged ? `; ${flagged} flagged to check` : ''}. ` +
      `Background ${r.bgHex}; ${r.pxPerMm.toFixed(2)} px/mm; ${Math.round(r.ms)} ms.${warn}`;
    app.on.setStatus(`${r.items.length} items in ${p.name}`);
    app.on.layoutStale();
  } catch (e) {
    p.status = 'error'; p.message = e.message;
    app.on.setStatus(`detection failed: ${e.message}`, 'bad');
  }
  if (!keep) app.on.markDirty();
  refresh();
}

// ------------------------------------------------------------------ the panel
function lenFields() {
  for (const el of document.querySelectorAll('#secInventory .u')) el.textContent = S.units;
}

export function refresh() {
  const list = $('photoList');
  list.innerHTML = S.photos.map((p) => {
    const n = S.items.filter((t) => t.photoId === p.id).length;
    const info = p.status === 'working' ? 'working…' : p.status === 'error' ? 'problem' : p.status === 'new' ? 'not detected' : `${n} items`;
    return `<div class="photo${p.id === S.activePhoto ? ' on' : ''}" data-id="${p.id}"><b>${escapeHtml(p.short)}</b>` +
      `<span class="pname">${escapeHtml(p.name)}</span><span class="pinfo">${info}</span>` +
      `<button class="mini" data-del="${p.id}" title="remove this photo and its items">✕</button></div>`;
  }).join('');
  const p = activePhoto();
  $('photoPanel').hidden = !p;
  if (p) {
    const m = p.calib.method;
    setSeg('calibSeg', 'm', m);
    $('calibRect').hidden = m === 'scale';
    $('calibScale').hidden = m !== 'scale';
    $('rectLabel').textContent = m === 'markers' ? 'Marker spacing' : 'Background size';
    $('rectNote').textContent = m === 'markers'
      ? 'Centre dot to centre dot: across the top, and down the left side.'
      : 'The real width × height of the rectangle whose corners the handles mark (turn on "Original photo" to see them).';
    $('markerButtons').hidden = m !== 'markers';
    $('cornerButtons').hidden = m !== 'corners';
    $('calW').value = +fromMm(p.calib.sizeMm.w, S.units).toFixed(3);
    $('calH').value = +fromMm(p.calib.sizeMm.h, S.units).toFixed(3);
    $('scaleKind').value = p.calib.scale.kind;
    $('dpiRow').hidden = p.calib.scale.kind !== 'dpi';
    $('pwRow').hidden = p.calib.scale.kind !== 'width';
    $('dpi').value = Math.round(p.calib.scale.dpi);
    $('dpiNote').textContent = p.dpiFromFile ? `file says ${p.dpiFromFile}${p.dpiFromFile < SCAN_MIN_DPI ? ' (not a scan)' : ''}` : '';
    $('photoW').value = +fromMm(p.calib.scale.widthMm, S.units).toFixed(3);
    $('bgAuto').checked = !p.seg.bgHex;
    $('bgColor').value = p.seg.bgHex || p.bgHex || '#c9c6c0';
    tolR.set(p.seg.tol); shadowR.set(p.seg.shadow); cleanR.set(p.seg.cleanMm);
    $('segMin').value = p.seg.minAreaMm2;
    $('wbMode').value = p.wb.mode;
    $('wbColor').value = p.wb.hex;
    $('wbColor').hidden = p.wb.mode !== 'color';
    $('detect').disabled = p.status === 'working';
    $('detect').textContent = p.status === 'ready' ? 'Detect again' : 'Detect items';
    const note = $('photoNote');
    note.textContent = p.message || '';
    note.className = `note${p.status === 'error' ? ' bad' : ''}`;
  }
  lenFields();
  // summary
  const all = S.items;
  if (!all.length) $('invSummary').textContent = S.photos.length ? 'No items yet: detect them in a photo.' : 'No items yet: add a photo of your objects, or try a sample.';
  else {
    const used = all.filter((t) => !t.excluded);
    const count = used.reduce((s, t) => s + (t.qty || 1), 0);
    const flagged = all.filter((t) => t.flags && t.flags.length).length;
    $('invSummary').innerHTML = `${all.length} items${count !== used.length ? ` (${count} objects counting quantities)` : ''}` +
      `${all.length - used.length ? `, ${all.length - used.length} excluded` : ''}; total area ${areaText(inventoryArea(all), S.units)}.` +
      (flagged ? ` <span class="warn">${flagged} flagged</span> (shown first in the Items view).` : '');
  }
  refreshSelection();
  app.on.refreshTarget && app.on.refreshTarget();
  paint();
}

function refreshSelection() {
  const sel = S.items.filter((t) => S.selection.has(t.id));
  $('selPanel').hidden = !sel.length;
  if (!sel.length) return;
  const one = sel.length === 1 ? sel[0] : null;
  $('selTitle').innerHTML = one
    ? `<b>${escapeHtml(itemLabel(one))}</b> · ${lenText(one.lenMm, S.units, S.units === 'in' ? 2 : 0)} × ${lenText(one.widMm, S.units, S.units === 'in' ? 2 : 0)}, ${areaText(one.areaMm2, S.units)}` +
      `${one.flags && one.flags.length ? ` <span class="warn">${one.flags.map(flagText).join(', ')}</span>` : ''}`
    : `<b>${sel.length} items selected</b>`;
  $('nameRow').hidden = !one; $('qtyRow').hidden = !one;
  if (one) { $('itemName').value = one.name; $('itemQty').value = one.qty || 1; }
  $('itemExclude').textContent = sel.every((t) => t.excluded) ? 'Include' : 'Exclude';
  $('itemMerge').disabled = sel.length < 2;
  $('itemSplit').disabled = !one;
}

const flagText = (f) => ({ edge: 'cut off by the photo edge?', large: 'unusually large: touching objects?', small: 'unusually small: noise?' }[f] || f);

// ------------------------------------------------------------------ item edits
function edited(photoIds) {
  for (const id of photoIds) { const p = S.photos.find((q) => q.id === id); if (p) p.edited = true; }
  // the size flags depend on the photo's other items
  for (const id of photoIds) flagSizes(S.items.filter((t) => t.photoId === id).map((t) => { t.area = t.areaMm2; t.flags = t.flags || []; return t; }));
  app.on.markDirty();
  app.on.layoutStale();
  refresh();
}

function selected() { return S.items.filter((t) => S.selection.has(t.id)); }

function bindItemEdits() {
  $('itemName').addEventListener('change', () => { const [t] = selected(); if (t) { t.name = $('itemName').value.trim() || t.name; edited([t.photoId]); } });
  $('itemQty').addEventListener('change', () => {
    const [t] = selected();
    if (t) { t.qty = Math.max(1, Math.min(99, Math.round(+$('itemQty').value) || 1)); edited([t.photoId]); }
  });
  $('itemExclude').addEventListener('click', () => {
    const sel = selected(), all = sel.every((t) => t.excluded);
    for (const t of sel) t.excluded = !all;
    edited(new Set(sel.map((t) => t.photoId)));
  });
  $('itemDelete').addEventListener('click', () => {
    const sel = selected();
    S.items = S.items.filter((t) => !S.selection.has(t.id));
    S.selection.clear();
    edited(new Set(sel.map((t) => t.photoId)));
  });
  $('itemMerge').addEventListener('click', () => {
    const sel = selected();
    try {
      const m = mergeItems(sel, { id: sel[0].id, name: sel[0].name, flags: [] });
      const at = S.items.indexOf(sel[0]);
      S.items = S.items.filter((t) => !S.selection.has(t.id));
      S.items.splice(Math.min(at, S.items.length), 0, m);
      app.itemCanvas.delete(m.id);
      S.selection = new Set([m.id]);
      edited([m.photoId]);
    } catch (e) { app.on.setStatus(e.message, 'bad'); }
  });
  $('itemSplit').addEventListener('click', () => {
    splitMode = !splitMode;
    $('itemSplit').setAttribute('aria-pressed', String(splitMode));
    if (splitMode) { pickMode = false; $('bgPick').setAttribute('aria-pressed', 'false'); setView('photo'); }
    paint();
  });
}

function doSplit(item, a, b) {
  // a, b in rectified photo px -> the item's crop px
  const pa = [a[0] - item.x0, a[1] - item.y0], pb = [b[0] - item.x0, b[1] - item.y0];
  const parts = splitItem(item, pa, pb, 20);
  if (parts.length < 2) { app.on.setStatus('that line does not cut the item in two', 'warn'); return; }
  const at = S.items.indexOf(item);
  parts.forEach((t, i) => { t.id = i ? newId(`${item.photoId}-`) : item.id; t.name = item.name; t.flags = []; });
  app.itemCanvas.delete(item.id);
  S.items.splice(at, 1, ...parts);
  S.selection = new Set(parts.map((t) => t.id));
  splitMode = false;
  $('itemSplit').setAttribute('aria-pressed', 'false');
  edited([item.photoId]);
}

// ------------------------------------------------------------------ Photo view
let splitMode = false, pickMode = false, drag = null, line = null, hoverId = null;

function showingRect(p) { return p && p.rect && !$('showOriginal').checked; }

function rectCanvas(p) {
  if (!p.rectCanvas) {
    const c = document.createElement('canvas');
    c.width = p.rect.width; c.height = p.rect.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p.rect.data), p.rect.width, p.rect.height), 0, 0);
    p.rectCanvas = c;
  }
  return p.rectCanvas;
}

function origCanvas(p) {
  if (!p.origCanvas) {
    const c = document.createElement('canvas');
    c.width = p.rgba.width; c.height = p.rgba.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p.rgba.data), p.rgba.width, p.rgba.height), 0, 0);
    p.origCanvas = c;
  }
  return p.origCanvas;
}

/** The item's outline as a Path2D in rectified photo px (cached). */
function outlinePath(it) {
  if (!it._path) {
    if (!it.outline) it.outline = itemOutline(it);
    const path = new Path2D();
    for (const L of it.outline) {
      L.xs.forEach((u, i) => {
        const x = it.x0 + it.cx + u * it.pxPerMm, y = it.y0 + it.cy + L.ys[i] * it.pxPerMm;
        if (i) path.lineTo(x, y); else path.moveTo(x, y);
      });
      path.closePath();
    }
    it._path = path;
  }
  return it._path;
}

function itemAt(p, x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  for (const it of S.items) {
    if (it.photoId !== p.id) continue;
    const u = xi - it.x0, v = yi - it.y0;
    if (u >= 0 && v >= 0 && u < it.w && v < it.h && it.mask[v * it.w + u]) return it;
  }
  return null;
}

function handlesActive(p) { return p && !showingRect(p) && p.calib.method === 'corners'; }

registerView('photo', {
  empty() {
    if (!S.photos.length) {
      return '<h2>Start with your objects</h2><ol><li>Photograph about a hundred loose objects from straight above, not touching, on a plain background.</li>' +
        '<li>Add the photo (left), set its scale, and detect the items. Or try a sample inventory.</li>' +
        '<li>Then add a target picture, and Arrange.</li></ol>';
    }
    return activePhoto() ? '' : 'Choose a photo on the left.';
  },
  size() {
    const p = activePhoto();
    return showingRect(p) ? { w: p.rect.width, h: p.rect.height } : { w: p.rgba.width, h: p.rgba.height };
  },
  cursor: () => (splitMode || pickMode ? 'pick' : ''),
  hint() {
    const p = activePhoto();
    if (pickMode) return 'Click the background to set its color.';
    if (splitMode) return 'Drag a line across the item to cut it in two.';
    if (handlesActive(p)) return 'Drag the four handles to the corners of the background.';
    if (p && p.status === 'ready') return 'Click an item to select it; Shift-click for several.';
    return '';
  },
  paint(ctx, k, kcss) {
    const p = activePhoto();
    const rect = showingRect(p);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(rect ? rectCanvas(p) : origCanvas(p), 0, 0, (rect ? p.rect.width : p.rgba.width) * k, (rect ? p.rect.height : p.rgba.height) * k);
    const lw = (n) => (n * k) / kcss;       // n CSS px in device px
    if (rect) {
      ctx.save();
      ctx.scale(k, k);
      for (const it of S.items) {
        if (it.photoId !== p.id) continue;
        const sel = S.selection.has(it.id), flag = it.flags && it.flags.length;
        ctx.lineWidth = lw(sel ? 3 : 1.6) / k;
        ctx.setLineDash(flag && !sel ? [lw(5) / k, lw(3) / k] : []);
        ctx.strokeStyle = sel ? '#ffd84a' : it.excluded ? '#888' : flag ? '#e39820' : it.id === hoverId ? '#fff' : '#ababff';
        ctx.stroke(outlinePath(it));
        if (it.excluded) { ctx.fillStyle = '#0008'; ctx.fill(outlinePath(it)); }
      }
      ctx.restore();
      ctx.setLineDash([]);
      // inventory numbers, at each item's centre
      const nums = invNumbers();
      ctx.font = `700 ${lw(12)}px system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const it of S.items) {
        const n = it.photoId === p.id && nums.get(it.id);
        if (!n) continue;
        const x = (it.x0 + it.cx) * k, y = (it.y0 + it.cy) * k;
        ctx.lineWidth = lw(3); ctx.strokeStyle = '#000c'; ctx.strokeText(String(n), x, y);
        ctx.fillStyle = S.selection.has(it.id) ? '#ffd84a' : '#fff'; ctx.fillText(String(n), x, y);
      }
      if (line) {
        ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = lw(2);
        ctx.beginPath(); ctx.moveTo(line[0][0] * k, line[0][1] * k); ctx.lineTo(line[1][0] * k, line[1][1] * k); ctx.stroke();
      }
    } else if (p.calib.corners && p.calib.method !== 'scale') {
      const q = p.calib.corners;
      ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = lw(2);
      ctx.beginPath();
      q.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
      ctx.closePath(); ctx.stroke();
      for (const [i, [x, y]] of q.entries()) {
        ctx.fillStyle = '#ffd84a';
        ctx.beginPath(); ctx.arc(x * k, y * k, lw(p.calib.method === 'corners' ? 8 : 5), 0, 2 * Math.PI); ctx.fill();
        ctx.fillStyle = '#000'; ctx.font = `${lw(10)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(['TL', 'TR', 'BR', 'BL'][i], x * k, y * k);
      }
    }
  },
  down(x, y, ev) {
    const p = activePhoto();
    if (!p) return;
    if (pickMode) {
      const src = showingRect(p) ? p.rect : p.rgba;
      const xi = Math.floor(x), yi = Math.floor(y);
      if (xi < 0 || yi < 0 || xi >= src.width || yi >= src.height) return;
      const q = 4 * (yi * src.width + xi);
      // undo the white balance on rectified pixels: detection sees the raw colors
      const g = showingRect(p) ? p.gains : [1, 1, 1];
      const hex = '#' + [0, 1, 2].map((c) => {
        const lin = toLinear(src.data[q + c] / 255) / g[c];
        const e = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
        return Math.round(255 * Math.max(0, Math.min(1, e))).toString(16).padStart(2, '0');
      }).join('');
      p.seg.bgHex = hex;
      pickMode = false;
      $('bgPick').setAttribute('aria-pressed', 'false');
      app.on.markDirty();
      refresh();
      app.on.setStatus(`background set to ${hex}: Detect again to use it`);
      return;
    }
    if (handlesActive(p)) {
      const tol = 14 / (parseFloat($('view').style.width) / p.rgba.width);
      let best = -1, bd = Infinity;
      p.calib.corners.forEach(([cx, cy], i) => { const d = Math.hypot(cx - x, cy - y); if (d < bd) { bd = d; best = i; } });
      if (bd < tol * 2.5) drag = best;
      return;
    }
    if (!showingRect(p)) return;
    if (splitMode) { line = [[x, y], [x, y]]; return; }
    const it = itemAt(p, x, y);
    if (!ev.shiftKey) S.selection.clear();
    if (it) { if (S.selection.has(it.id) && ev.shiftKey) S.selection.delete(it.id); else S.selection.add(it.id); }
    refreshSelection();
    paint();
  },
  move(x, y) {
    const p = activePhoto();
    if (drag !== null) {
      p.calib.corners[drag] = [Math.max(0, Math.min(p.rgba.width, x)), Math.max(0, Math.min(p.rgba.height, y))];
      paint();
    } else if (line) { line[1] = [x, y]; paint(); }
  },
  up(x, y) {
    const p = activePhoto();
    if (drag !== null) { drag = null; app.on.markDirty(); app.on.setStatus('corners moved: Detect items to apply'); return; }
    if (line) {
      const l = line; line = null;
      if (Math.hypot(l[1][0] - l[0][0], l[1][1] - l[0][1]) < 3) { paint(); return; }
      const mid = [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2];
      let it = itemAt(p, ...mid);
      if (!it) { const sel = selected(); if (sel.length === 1) it = sel[0]; }
      if (!it) { app.on.setStatus('draw the line across the item to split', 'warn'); paint(); return; }
      doSplit(it, l[0], l[1]);
    }
  },
  hover(x, y, ev) {
    const p = activePhoto();
    if (!showingRect(p)) return;
    const it = itemAt(p, x, y);
    const id = it ? it.id : null;
    if (id !== hoverId) { hoverId = id; paint(); }
    tip(ev, it ? `${itemLabel(it)} · ${lenText(it.lenMm, S.units, 0)} × ${lenText(it.widMm, S.units, 0)}${it.qty > 1 ? ` · ×${it.qty}` : ''}${it.excluded ? ' · excluded' : ''}` : '');
  },
  key(ev) {
    if (ev.key === 'Delete' && S.selection.size) $('itemDelete').click();
    if (ev.key === 'Escape') { S.selection.clear(); splitMode = false; pickMode = false; refresh(); }
  },
});

// ------------------------------------------------------------------ Items view
registerView('items', {
  dom(grid) {
    // flagged first, then by inventory number, excluded last
    const nums = invNumbers();
    const rank = (t) => (t.flags && t.flags.length ? 0 : 1e6) + (nums.get(t.id) || 2e6);
    const sorted = S.items.slice().sort((a, b) => rank(a) - rank(b));
    grid.innerHTML = '';
    for (const it of sorted) {
      const card = document.createElement('div');
      card.className = `icard${S.selection.has(it.id) ? ' sel' : ''}${it.flags && it.flags.length ? ' flag' : ''}${it.excluded ? ' off' : ''}`;
      card.tabIndex = 0;
      const pic = document.createElement('div');
      pic.className = 'pic';
      pic.appendChild(copyCanvas(itemCanvas(it)));
      card.appendChild(pic);
      const info = document.createElement('div');
      info.innerHTML = `<b>${escapeHtml(itemLabel(it, nums))}</b>${lenText(it.lenMm, S.units, S.units === 'in' ? 1 : 0)} × ${lenText(it.widMm, S.units, S.units === 'in' ? 1 : 0)}` +
        `${it.qty > 1 ? ` <span class="chip">×${it.qty}</span>` : ''}${it.excluded ? ' <span class="chip">excluded</span>' : ''}` +
        `${it.flags && it.flags.length ? `<div class="fl">${it.flags.map(flagText).join('; ')}</div>` : ''}`;
      card.appendChild(info);
      const pick = (ev) => {
        if (!ev.shiftKey) S.selection.clear();
        if (S.selection.has(it.id) && ev.shiftKey) S.selection.delete(it.id); else S.selection.add(it.id);
        S.activePhoto = it.photoId;
        refresh();
      };
      card.addEventListener('click', pick);
      card.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(ev); } });
      card.addEventListener('dblclick', () => { S.activePhoto = it.photoId; S.selection = new Set([it.id]); refresh(); setView('photo'); });
      grid.appendChild(card);
    }
  },
  empty: () => (S.items.length ? '' : 'No items yet.'),
  hint: () => (S.items.length ? 'Numbered in reading order, photo by photo: the number each item has on every page. Flagged first. Click to select, Shift-click for several, double-click to see it in its photo.' : ''),
});

function copyCanvas(src) {
  const c = document.createElement('canvas');
  const s = Math.min(1, 220 / Math.max(src.width, src.height));
  c.width = Math.max(1, Math.round(src.width * s)); c.height = Math.max(1, Math.round(src.height * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

// ------------------------------------------------------------------ binding
let tolR, shadowR, cleanR;

export function init() {
  spawn();
  const drop = $('photoDrop'), file = $('photoFile');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault(); drop.classList.remove('over');
    for (const f of e.dataTransfer.files) if (f.type.startsWith('image/')) await addPhotoFile(f).catch((err) => app.on.setStatus(err.message, 'bad'));
  });
  file.addEventListener('change', async () => {
    for (const f of file.files) await addPhotoFile(f).catch((err) => app.on.setStatus(err.message, 'bad'));
    file.value = '';
  });
  $('invSamples').innerHTML = Object.entries(SAMPLES).map(([k, s]) => `<button data-sample="${k}" title="a generated photo of ${s.count} objects, at a known scale">${s.label}</button>`).join('');
  for (const b of $('invSamples').querySelectorAll('button')) b.addEventListener('click', () => addSample(b.dataset.sample));

  $('photoList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      const p = S.photos.find((q) => q.id === del.dataset.del);
      if (!window.confirm(`Remove ${p.name} and its items?`)) return;
      S.photos = S.photos.filter((q) => q !== p);
      S.items = S.items.filter((t) => t.photoId !== p.id);
      if (S.activePhoto === p.id) S.activePhoto = S.photos.length ? S.photos[0].id : null;
      app.on.markDirty(); app.on.layoutStale();
      refresh();
      return;
    }
    const row = e.target.closest('.photo');
    if (row) { S.activePhoto = row.dataset.id; S.selection.clear(); refresh(); setView('photo'); }
  });

  for (const b of $('calibSeg').querySelectorAll('button')) b.addEventListener('click', () => {
    const p = activePhoto();
    p.calib.method = b.dataset.m;
    if (p.calib.method !== 'scale' && !p.calib.corners) p.calib.corners = defaultCorners(p.rgba);
    if (p.calib.method === 'corners') $('showOriginal').checked = true;
    app.on.markDirty();
    refresh();
  });
  const len = (id, set) => $(id).addEventListener('change', () => {
    const v = toMm(+$(id).value, S.units);
    if (v > 0) { set(activePhoto(), v); app.on.markDirty(); }
  });
  len('calW', (p, v) => { p.calib.sizeMm.w = v; });
  len('calH', (p, v) => { p.calib.sizeMm.h = v; });
  len('photoW', (p, v) => { p.calib.scale.widthMm = v; });
  $('dpi').addEventListener('change', () => { const v = +$('dpi').value; if (v > 0) { activePhoto().calib.scale.dpi = v; app.on.markDirty(); } });
  $('scaleKind').addEventListener('change', () => { activePhoto().calib.scale.kind = $('scaleKind').value; app.on.markDirty(); refresh(); });
  $('resetCorners').addEventListener('click', () => { const p = activePhoto(); p.calib.corners = defaultCorners(p.rgba); app.on.markDirty(); paint(); });
  $('printMarkers').addEventListener('click', () => {
    const w = window.open('', '_blank');
    if (!w) { app.on.setStatus('the browser blocked the new window: allow pop-ups for this page', 'bad'); return; }
    w.document.write(markerSheetHTML(PAPERS[$('paper').value] || PAPERS.letter));
    w.document.close();
  });

  $('bgAuto').addEventListener('change', () => { const p = activePhoto(); p.seg.bgHex = $('bgAuto').checked ? null : $('bgColor').value; app.on.markDirty(); });
  $('bgColor').addEventListener('input', () => { const p = activePhoto(); p.seg.bgHex = normalizeHex($('bgColor').value); $('bgAuto').checked = false; app.on.markDirty(); });
  $('bgPick').addEventListener('click', () => {
    pickMode = !pickMode;
    $('bgPick').setAttribute('aria-pressed', String(pickMode));
    if (pickMode) { splitMode = false; $('itemSplit').setAttribute('aria-pressed', 'false'); setView('photo'); }
    paint();
  });
  tolR = bindRange('segTol', (v) => `${v} ΔE`, (v) => { activePhoto().seg.tol = v; app.on.markDirty(); });
  shadowR = bindRange('segShadow', (v) => `${Math.round(v * 100)}%`, (v) => { activePhoto().seg.shadow = v; app.on.markDirty(); });
  cleanR = bindRange('segClean', (v) => `${v} mm`, (v) => { activePhoto().seg.cleanMm = v; app.on.markDirty(); });
  $('segMin').addEventListener('change', () => { activePhoto().seg.minAreaMm2 = Math.max(0, +$('segMin').value || 0); app.on.markDirty(); });
  $('wbMode').addEventListener('change', () => { activePhoto().wb.mode = $('wbMode').value; app.on.markDirty(); refresh(); });
  $('wbColor').addEventListener('input', () => { activePhoto().wb.hex = $('wbColor').value; app.on.markDirty(); });
  $('detect').addEventListener('click', () => { const p = activePhoto(); if (p) detect(p); });
  $('showOriginal').addEventListener('change', paint);
  bindItemEdits();
}
