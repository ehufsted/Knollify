// Step 3: arranging, and the Layout, Compare and Difference views.
//
// The solve runs in solveWorker.js; the layout on screen updates as it
// improves (a few times a second), and Stop keeps the best so far. A layout
// remembers the settings it was made with; changing the inventory, the target
// or the settings marks it out of date rather than deleting it.

import { app, $, setSeg } from './state.js';
import { registerView, paint, setView, tip } from './views.js';
import { drawLayout } from './draw.js';
import { preparedTarget } from './target.js';
import { invNumbers, itemLabel } from './inventory.js';
import * as edit from './edit.js';
import { PIPELINES, EFFORT, refineStages } from '../methods/index.js';
import { SNAP_STEPS } from '../core/poses.js';
import { toMm, fromMm } from '../core/units.js';

const S = app.state;
let worker = null, jobId = 0, running = false, paused = false;

function spawn() {
  if (worker) worker.terminate();
  worker = new Worker(new URL('../solveWorker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onMessage;
  worker.onerror = (e) => { app.on.setStatus(`solver: ${e.message}`, 'bad'); finish(); };
}

/** The fields the solver needs from an item (structured-cloned into the worker). */
const solverItem = (t) => ({
  id: t.id, name: t.name, qty: t.qty || 1, pxPerMm: t.pxPerMm, w: t.w, h: t.h, mask: t.mask, rgba: t.rgba,
  cx: t.cx, cy: t.cy, axis: t.axis, areaMm2: t.areaMm2, lenMm: t.lenMm, widMm: t.widMm, meanLin: t.meanLin,
});

/** The usable items as the solver saw them: ids, quantities, exclusions and shapes (a merge or split keeps an id). */
export const itemsSignature = () => S.items.map((t) => `${t.id}:${t.qty}:${t.excluded}:${t.areaMm2.toFixed(3)}`).join(',');

export function currentSettings() {
  return {
    canvas: { ...S.canvas }, settings: { ...S.settings },
    target: JSON.stringify([S.target.name, S.target.crop, S.target.adjust, S.target.fit]),
    items: itemsSignature(),
  };
}

/** What the solver (and the hand editor) works from: the usable items, the prepared target, the settings. Null when something is missing. */
export function solveInput() {
  const items = S.items.filter((t) => !t.excluded);
  const target = preparedTarget(720);
  if (!items.length || !target) return null;
  return {
    items: items.map(solverItem),
    targetRGBA: { width: target.width, height: target.height, data: target.data },
    canvas: { W: S.canvas.widthMm, H: S.canvas.heightMm, bgHex: S.canvas.bgHex, viewM: S.canvas.viewM },
    constraints: { rotation: S.settings.rotation, snapDeg: S.settings.snapDeg, gapMm: S.settings.gapMm, overhangPct: S.settings.overhangPct },
    objective: { matching: S.settings.matching, blend: S.settings.blend },
  };
}

function start(refine) {
  if (!S.items.some((t) => !t.excluded)) { app.on.setStatus('no items to arrange: add an inventory photo first', 'warn'); return; }
  if (!S.target.rgba) { app.on.setStatus('no target: choose a target picture first', 'warn'); return; }
  const input = solveInput();
  const e = EFFORT[S.settings.effort] || EFFORT.normal;
  const stages = refine ? refineStages(e) : (PIPELINES[S.settings.pipeline] || PIPELINES.greedyAnneal).stages(e);
  spawn();
  jobId++;
  running = true; paused = false;
  // Refine keeps the whole layout; a fresh Arrange keeps only what was locked
  const keep = !S.layout ? [] : refine ? S.layout.placements : S.layout.placements.filter((p) => p.locked);
  const startLayout = keep.length ? keep.map((p) => ({ id: p.id, copy: p.copy, x: p.x, y: p.y, rotDeg: p.rotDeg, locked: !!p.locked })) : null;
  worker.postMessage({ type: 'solve', jobId, input, stages, seed: S.settings.seed >>> 0, start: startLayout });
  edit.reset();
  S.layout = { placements: keep, snap: null, extras: null, stale: false, running: true, made: currentSettings() };
  app.on.setStatus(refine ? 'refining…' : 'arranging…');
  refresh();
  if (!['layout', 'compare'].includes(S.view)) setView('layout');
}

function onMessage(ev) {
  const m = ev.data;
  if (m.jobId !== jobId) return;
  if (m.type === 'note') { app.on.setStatus(m.text, 'warn'); return; }
  if (m.type === 'error') { app.on.setStatus(`arranging failed: ${m.message}`, 'bad'); console.error(m.stack); finish(); return; }
  S.layout.placements = m.snap.placements;
  S.layout.snap = m.snap;
  if (m.type === 'progress') {
    $('progBar').style.width = `${Math.round(100 * (m.snap.stage + m.snap.progress) / m.snap.stages)}%`;
    $('solveNote').textContent = `${m.snap.label}… ${m.snap.used} of ${m.snap.total} placed · ${(m.snap.elapsed / 1000).toFixed(1)} s`;
    updateStats();
    if (['layout', 'compare'].includes(S.view)) paint();
    return;
  }
  // done
  S.layout.extras = m.extras;
  const rep = m.extras.reports && m.extras.reports.legalize;
  $('solveNote').textContent = `${m.stopped ? 'Stopped' : 'Done'}: ${m.snap.used} of ${m.snap.total} placed in ${(m.snap.elapsed / 1000).toFixed(1)} s` +
    `${rep && rep.moved ? `; ${rep.moved} moved to make the layout buildable` : ''}.` +
    `${m.snap.used < m.snap.total ? ' The rest made the picture no closer where they could go.' : ''}`;
  $('progBar').style.width = '100%';
  app.on.setStatus(m.stopped ? 'stopped: best layout kept' : 'arranged');
  finish();
  app.on.markDirty();
}

function finish() {
  running = false; paused = false;
  if (S.layout) S.layout.running = false;
  edit.reset();
  refresh();
  updateStats();
  paint();
  app.on.refreshOutput();
}

export function layoutStale() {
  if (S.layout && !S.layout.running) S.layout.stale = true;
  edit.reset();
  refresh();
}

export function refresh() {
  $('rotation').value = S.settings.rotation;
  $('snapRow').hidden = S.settings.rotation !== 'snap';
  $('snapDeg').value = String(S.settings.snapDeg);
  $('gapMm').value = +fromMm(S.settings.gapMm, S.units).toFixed(S.units === 'in' ? 3 : 2);
  $('overhang').value = S.settings.overhangPct;
  $('pipeline').value = S.settings.pipeline;
  $('pipelineBlurb').textContent = (PIPELINES[S.settings.pipeline] || {}).blurb || '';
  $('effort').value = S.settings.effort;
  $('seed').value = S.settings.seed;
  $('solve').disabled = running;
  $('stop').disabled = !running;
  $('pause').disabled = !running;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  $('refine').disabled = running || !S.layout || !S.layout.placements.length;
  $('staleBanner').hidden = !(S.layout && S.layout.stale);
  edit.refresh();
}

export function updateStats() {
  const objs = S.items.filter((t) => !t.excluded).reduce((s, t) => s + (t.qty || 1), 0);
  $('statItems').textContent = S.items.length ? `${objs}` : '—';
  const sn = S.layout && S.layout.snap;
  $('statPlaced').textContent = sn ? `${sn.used} of ${sn.total}` : '—';
  $('statCover').textContent = sn ? `${Math.round(sn.coverage * 100)}%` : '—';
  $('statDE').textContent = sn ? sn.rmsDE.toFixed(1) : '—';
}

// ------------------------------------------------------------------ views
const byId = () => new Map(S.items.map((t) => [t.id, t]));

/** Placements labelled with their items' inventory numbers (when Numbers is on). */
function numbered() {
  const pl = S.layout.placements;
  if (!$('showNums').checked) return pl;
  const nums = invNumbers();
  return pl.map((p) => ({ ...p, num: nums.get(p.id) }));
}

function squintPx(k) { return $('squint').checked ? S.canvas.viewM * 1000 * Math.tan((0.2 * Math.PI) / 180) * k : 0; }

function paintTargetInto(ctx, x, y, w, h, blurPx) {
  const t = preparedTarget(720);
  if (!t) return;
  ctx.save();
  if (blurPx) ctx.filter = `blur(${blurPx}px)`;
  ctx.drawImage(t.canvas, x, y, w, h);
  ctx.restore();
}

const noLayout = () => (!S.layout ? '<h2>No layout yet</h2><p>With an inventory and a target in place, press <b>Arrange</b>.</p>' : '');

registerView('layout', {
  empty: noLayout,
  size: () => ({ w: S.canvas.widthMm, h: S.canvas.heightMm }),
  hint: () => (S.layout && S.layout.running ? 'Improving… Stop keeps the best so far.'
    : edit.active() ? 'Click to select, drag to move; R turns, L locks, Delete to tray, Ctrl+Z undoes.' : edit.whyNot()),
  paint(ctx, k, kcss) {
    const blur = squintPx(k);
    if (blur) ctx.filter = `blur(${blur}px)`;
    drawLayout(ctx, numbered(), byId(), S.canvas.widthMm, S.canvas.heightMm, S.canvas.bgHex, k, { numbers: $('showNums').checked && !blur });
    ctx.filter = 'none';
    if (!S.layout.running) edit.paintOverlay(ctx, k, k / kcss);   // k / kcss: device px per CSS px
  },
  down(x, y) { if (!S.layout.running) edit.down(x, y); },
  move(x, y) { edit.move(x, y); },
  up() { edit.up(); },
  key(ev) { if (!S.layout.running) edit.key(ev); },
  hover(x, y, ev) {
    if (edit.hover(x, y, ev)) return;
    const p = placementAt(x, y);
    if (!p) { tip(ev, ''); return; }
    const it = byId().get(p.id);
    tip(ev, `${itemLabel(it)}${p.copy ? ` (copy ${p.copy + 1})` : ''} · turned ${Math.round(p.rotDeg)}°`);
  },
});

/** The placement under a canvas point (mm), by the item's own mask. */
function placementAt(x, y) {
  const items = byId();
  for (const p of S.layout ? S.layout.placements : []) {
    const it = items.get(p.id);
    if (!it) continue;
    const th = (p.rotDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
    const dx = x - p.x, dy = y - p.y;
    const u = Math.floor(it.cx + (c * dx + s * dy) * it.pxPerMm), v = Math.floor(it.cy + (-s * dx + c * dy) * it.pxPerMm);
    if (u >= 0 && v >= 0 && u < it.w && v < it.h && it.mask[v * it.w + u]) return p;
  }
  return null;
}

const GAP = 0.04;   // gap between side-by-side panels, share of the width
registerView('compare', {
  empty: () => noLayout() || (preparedTarget() ? '' : 'No target.'),
  size() {
    const W = S.canvas.widthMm, H = S.canvas.heightMm;
    return $('cmpMode').value === 'side' ? { w: W * (2 + GAP), h: H } : { w: W, h: H };
  },
  hint: () => ({ side: 'The layout and the prepared target.', overlay: 'Slide to fade the target over the layout.', wipe: 'Slide to wipe between layout and target.' }[$('cmpMode').value]),
  paint(ctx, k) {
    const W = S.canvas.widthMm, H = S.canvas.heightMm;
    const blur = squintPx(k), amt = +$('cmpAmt').value, mode = $('cmpMode').value;
    ctx.save();
    if (blur) ctx.filter = `blur(${blur}px)`;
    drawLayout(ctx, S.layout.placements, byId(), W, H, S.canvas.bgHex, k);
    ctx.restore();
    if (mode === 'side') paintTargetInto(ctx, W * (1 + GAP) * k, 0, W * k, H * k, blur);
    else if (mode === 'overlay') { ctx.globalAlpha = amt; paintTargetInto(ctx, 0, 0, W * k, H * k, blur); ctx.globalAlpha = 1; }
    else {
      ctx.save(); ctx.beginPath(); ctx.rect(W * amt * k, 0, W * (1 - amt) * k, H * k); ctx.clip();
      paintTargetInto(ctx, 0, 0, W * k, H * k, blur); ctx.restore();
      ctx.fillStyle = '#ffd84a'; ctx.fillRect(W * amt * k - 1, 0, 2, H * k);
    }
  },
});

registerView('heat', {
  empty() {
    if (noLayout()) return noLayout();
    if (!S.layout.extras) return 'The difference map appears when arranging finishes.';
    return '';
  },
  size: () => ({ w: S.canvas.widthMm, h: S.canvas.heightMm }),
  hint: () => `Where the layout differs most from the target, both blurred as from ${S.canvas.viewM} m: brighter is worse.${S.layout && S.layout.stale ? ' (Out of date.)' : ''}`,
  paint(ctx, k) {
    const W = S.canvas.widthMm, H = S.canvas.heightMm, x = S.layout.extras;
    ctx.globalAlpha = 0.35;
    drawLayout(ctx, S.layout.placements, byId(), W, H, S.canvas.bgHex, k);
    ctx.globalAlpha = 1;
    const sorted = Float32Array.from(x.err).sort();
    const hi = Math.max(1e-9, sorted[Math.floor(sorted.length * 0.98)]);
    const c = document.createElement('canvas');
    c.width = x.w; c.height = x.h;
    const img = c.getContext('2d').createImageData(x.w, x.h);
    for (let p = 0; p < x.w * x.h; p++) {
      const t = Math.min(1, Math.sqrt(x.err[p] / hi));
      img.data[4 * p] = 255; img.data[4 * p + 1] = Math.round(255 * (1 - t * 0.85)); img.data[4 * p + 2] = Math.round(60 * (1 - t));
      img.data[4 * p + 3] = Math.round(220 * t);
    }
    c.getContext('2d').putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(c, 0, 0, W * k, H * k);
  },
});

// ------------------------------------------------------------------ binding
export function init() {
  $('snapDeg').innerHTML = SNAP_STEPS.map((s) => `<option value="${s}">${s}°</option>`).join('');
  $('pipeline').innerHTML = Object.entries(PIPELINES).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
  $('effort').innerHTML = Object.entries(EFFORT).map(([k, e]) => `<option value="${k}">${e.label}</option>`).join('');
  const set = (key, v) => { S.settings[key] = v; app.on.markDirty(); app.on.layoutStale(); refresh(); };
  $('rotation').addEventListener('change', () => set('rotation', $('rotation').value));
  $('snapDeg').addEventListener('change', () => set('snapDeg', +$('snapDeg').value));
  $('gapMm').addEventListener('change', () => { const v = toMm(+$('gapMm').value, S.units); if (v >= 0) set('gapMm', v); });
  $('overhang').addEventListener('change', () => set('overhangPct', Math.max(0, Math.min(90, +$('overhang').value || 0))));
  $('pipeline').addEventListener('change', () => { S.settings.pipeline = $('pipeline').value; app.on.markDirty(); refresh(); });
  $('effort').addEventListener('change', () => { S.settings.effort = $('effort').value; app.on.markDirty(); });
  $('seed').addEventListener('change', () => { S.settings.seed = Math.max(0, Math.round(+$('seed').value) || 0); app.on.markDirty(); });
  $('solve').addEventListener('click', () => start(false));
  $('refine').addEventListener('click', () => start(true));
  edit.init();
  $('stop').addEventListener('click', () => { if (running && worker) { worker.postMessage({ type: 'stop' }); app.on.setStatus('stopping…'); } });
  $('pause').addEventListener('click', () => {
    if (!running) return;
    paused = !paused;
    worker.postMessage({ type: paused ? 'pause' : 'resume' });
    app.on.setStatus(paused ? 'paused' : 'arranging…');
    refresh();
  });
  for (const id of ['squint', 'showNums']) $(id).addEventListener('change', paint);
  $('cmpMode').addEventListener('change', () => { $('cmpAmt').hidden = $('cmpMode').value === 'side'; paint(); });
  $('cmpAmt').addEventListener('input', paint);
  setSeg('viewSeg', 'view', S.view);
}
