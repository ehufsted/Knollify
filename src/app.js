// Knollify's UI entry point: wires the step modules together, and owns the
// project file (save / open), the unsaved-changes guard and crash recovery.
//
// The work itself happens in workers (photoWorker.js, solveWorker.js); the
// step modules under app/ gather settings and paint. PROJECTS ARE FILES the
// user keeps (core/project.js); the browser's IndexedDB only holds a safety
// copy of unsaved work, offered back after a crash.

import { app, $, download } from './app/state.js';
import { setView, bindStage, paint } from './app/views.js';
import * as inventory from './app/inventory.js';
import * as target from './app/target.js';
import * as arrange from './app/arrange.js';
import * as output from './app/output.js';
import { projectJSON, parseProject, EXT, CANVAS_DEFAULTS, SETTINGS_DEFAULTS } from './core/project.js';
import { encodeRLE } from './core/raster.js';
import { ADJUST_DEFAULTS, CROP_DEFAULT } from './core/target.js';
import { FIT_DEFAULT } from './core/fit.js';

const S = app.state;

// ------------------------------------------------------------------ hooks
function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = cls;
}

function markDirty() {
  S.dirty = true;
  $('dirtyDot').hidden = false;
  scheduleAutosave();
}

function markClean() {
  S.dirty = false;
  $('dirtyDot').hidden = true;
  clearAutosave();
}

function refreshAll() {
  inventory.refresh();
  target.refresh();
  arrange.refresh();
  arrange.updateStats();
  output.refresh();
  $('projName').textContent = S.fileName || S.name;
  paint();
}

Object.assign(app.on, {
  setStatus, markDirty, refreshAll,
  layoutStale: () => { arrange.layoutStale(); output.refresh(); },
  refreshTarget: () => target.refresh(),
  refreshOutput: () => output.refresh(),
  // after a hand edit in the Layout view (app/edit.js)
  afterEdit: () => { arrange.refresh(); arrange.updateStats(); output.refresh(); paint(); },
  // for driving the app from DevTools / the CDP harness
  collectProject: () => collectProject(), projectText: () => projectJSON(collectProject()),
  applyProject: (text) => applyProject(text),
});

// ------------------------------------------------------------------ project files
export function collectProject() {
  return {
    name: S.name, units: S.units,
    photos: S.photos.map((p) => ({ id: p.id, name: p.name, src: p.src, calib: p.calib, seg: p.seg, wb: p.wb })),
    items: S.items.map((t) => ({ id: t.id, photoId: t.photoId, name: t.name, qty: t.qty || 1, excluded: !!t.excluded, x0: t.x0, y0: t.y0, w: t.w, h: t.h, mask: encodeRLE(t.mask) })),
    target: { src: S.target.src, name: S.target.name, crop: S.target.crop, adjust: S.target.adjust, fit: S.target.fit },
    canvas: S.canvas, settings: S.settings,
    layout: S.layout && S.layout.placements.length && !S.layout.running ? {
      placements: S.layout.placements.map((p) => ({ id: p.id, copy: p.copy || 0, x: p.x, y: p.y, rotDeg: p.rotDeg, locked: !!p.locked })),
      rmsDE: S.layout.snap ? S.layout.snap.rmsDE : null, coverage: S.layout.snap ? S.layout.snap.coverage : null,
      stale: !!S.layout.stale,
    } : null,
  };
}

function resetState() {
  Object.assign(S, {
    name: 'Untitled', units: 'mm', photos: [], activePhoto: null, items: [], selection: new Set(),
    target: { src: null, name: '', rgba: null, crop: { ...CROP_DEFAULT }, adjust: { ...ADJUST_DEFAULTS }, fit: { ...FIT_DEFAULT } },
    canvas: { ...CANVAS_DEFAULTS }, settings: { ...SETTINGS_DEFAULTS }, layout: null, fileHandle: null, fileName: null,
  });
  app.itemCanvas.clear();
}

/** Open a parsed project: photos are rectified again and their saved items cut out of them. */
export async function applyProject(text, fileName = null, handle = null) {
  let parsed;
  try { parsed = parseProject(text); } catch (e) { setStatus(e.message, 'bad'); window.alert(`Could not open this file.\n\n${e.message}`); return false; }
  const { project: pr, problems } = parsed;
  // load everything before touching the current state, so a failure leaves it as it was
  setStatus('opening project…');
  const pixels = [];
  try {
    for (const p of pr.photos) pixels.push(await inventory.photoPixels(p.src));
  } catch (e) {
    setStatus(`could not open: ${e.message}`, 'bad');
    window.alert(`Could not open this project: one of its photos is unreadable.\n\n${e.message}`);
    return false;
  }
  resetState();
  Object.assign(S, { name: pr.name, units: pr.units, canvas: pr.canvas, settings: pr.settings, fileName, fileHandle: handle });
  S.target.crop = pr.target.crop; S.target.adjust = pr.target.adjust; S.target.fit = pr.target.fit;
  pr.photos.forEach((pp, i) => {
    const p = inventory.photoFromProject(pp);
    p.rgba = pixels[i].rgba;
    p.short = String.fromCharCode(65 + (i % 26));
    S.photos.push(p);
  });
  S.activePhoto = S.photos.length ? S.photos[0].id : null;
  for (const p of S.photos) await inventory.detect(p, pr.items.filter((t) => t.photoId === p.id));
  if (pr.target.src) {
    try { await target.setTarget(pr.target.src, pr.target.name || pr.target.src.name || 'target', true); } catch (e) { problems.push(`target: ${e.message}`); }
  }
  if (pr.layout) {
    const area = new Map(S.items.map((t) => [t.id, t.areaMm2]));
    const pl = pr.layout.placements.filter((p) => area.has(p.id)).map((p, n) => ({ ...p, n }));
    const total = S.items.filter((t) => !t.excluded).reduce((s, t) => s + (t.qty || 1), 0);
    S.layout = {
      placements: pl, extras: null, stale: !!pr.layout.stale, running: false, made: arrange.currentSettings(),
      snap: { used: pl.length, total, coverage: pl.reduce((s, p) => s + area.get(p.id), 0) / (S.canvas.widthMm * S.canvas.heightMm), rmsDE: pr.layout.rmsDE ?? NaN },
    };
  }
  markClean();
  refreshAll();
  setView(S.layout ? 'layout' : 'photo');
  setStatus(problems.length ? `opened, with ${problems.length} problem(s): ${problems.slice(0, 3).join('; ')}` : 'project opened', problems.length ? 'warn' : '');
  return true;
}

async function save(as = false) {
  if (S.layout && S.layout.running) { setStatus('stop arranging before saving', 'warn'); return; }
  const text = projectJSON(collectProject());
  const name = (S.fileName || `${S.name.replace(/[^\w.-]+/g, '_') || 'knollify'}${EXT}`);
  try {
    if (window.showSaveFilePicker) {
      let h = as ? null : S.fileHandle;
      if (!h) {
        h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Knollify project', accept: { 'application/json': ['.json'] } }] });
      }
      const w = await h.createWritable();
      await w.write(text);
      await w.close();
      S.fileHandle = h; S.fileName = h.name;
    } else {
      download(text, name, 'application/json');
      S.fileName = name;
    }
    if (S.name === 'Untitled') S.name = S.fileName.replace(/\.knoll\.json$|\.json$/i, '');
    markClean();
    $('projName').textContent = S.fileName;
    setStatus(`saved ${S.fileName} (${(text.length / 1e6).toFixed(1)} MB)`);
  } catch (e) {
    if (e.name !== 'AbortError') setStatus(`not saved: ${e.message}`, 'bad');
  }
}

async function open() {
  if (S.dirty && !window.confirm('Open another project? Unsaved changes to this one will be lost.')) return;
  if (window.showOpenFilePicker) {
    try {
      const [h] = await window.showOpenFilePicker({ types: [{ description: 'Knollify project', accept: { 'application/json': ['.json'] } }] });
      const f = await h.getFile();
      await applyProject(await f.text(), f.name, h);
    } catch (e) { if (e.name !== 'AbortError') setStatus(e.message, 'bad'); }
    return;
  }
  $('projectFile').click();
}

// ------------------------------------------------------------------ crash recovery (IndexedDB)
const DB = 'knollify', STORE = 'autosave';
let autosaveTimer = null;

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
  });
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(async () => {
    if (!S.dirty || (S.layout && S.layout.running)) return;
    try { await idbDo('readwrite', (st) => st.put({ at: Date.now(), name: S.fileName || S.name, text: projectJSON(collectProject()) }, 'last')); } catch { /* storage unavailable */ }
  }, 15000);
}

function clearAutosave() {
  clearTimeout(autosaveTimer);
  idbDo('readwrite', (st) => st.delete('last')).catch(() => {});
}

async function offerRecovery() {
  let rec = null;
  try { rec = await idbDo('readonly', (st) => st.get('last')); } catch { return; }
  if (!rec || !rec.text) return;
  $('restoreText').textContent = `Unsaved work on "${rec.name}" from ${new Date(rec.at).toLocaleString()} was kept when this page last closed.`;
  const dlg = $('restoreDlg');
  dlg.showModal();
  $('restoreYes').onclick = async () => { dlg.close(); if (await applyProject(rec.text)) markDirty(); };
  $('restoreNo').onclick = () => { dlg.close(); clearAutosave(); };
}

// ------------------------------------------------------------------ init
function init() {
  inventory.init();
  target.init();
  arrange.init();
  output.init();
  bindStage();
  $('newProject').addEventListener('click', () => {
    if (S.dirty && !window.confirm('Start a new project? Unsaved changes will be lost.')) return;
    resetState(); markClean(); refreshAll(); setView('photo'); setStatus('new project');
  });
  $('openProject').addEventListener('click', open);
  $('projectFile').addEventListener('change', async () => {
    const f = $('projectFile').files[0];
    $('projectFile').value = '';
    if (f) await applyProject(await f.text(), f.name);
  });
  $('saveProject').addEventListener('click', () => save(false));
  $('saveAs').addEventListener('click', () => save(true));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(e.shiftKey); }
  });
  window.addEventListener('beforeunload', (e) => {
    if (!S.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });
  refreshAll();
  setView('photo');
  setStatus('ready');
  offerRecovery();
}

init();
