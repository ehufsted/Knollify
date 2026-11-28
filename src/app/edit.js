// Editing the layout by hand, in the Layout view.
//
//   click        select an item (Escape: none)
//   drag         move it; outlined red where it would clash, and not moved if
//                dropped there
//   R, Shift+R   turn it by the edit step (knolled 90°, snap N°, free 15°;
//                with Alt, 1° in free mode)
//   L            lock or unlock it: Arrange and Refine work around locked items
//   Delete       back to the tray of unused items
//   tray         click an unused item, then click the canvas to place it
//   Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z)   undo / redo
//
// THE SAME RULES AS THE SOLVER. Edits run on an engine problem (engine.js)
// built in the page from the layout, so a hand move is legal exactly when the
// solver would allow it (gap, canvas edge, overhang), and the score, coverage
// and Difference map update as you go. The layout must be current: after the
// settings change, Refine it first (its poses may not fit the new rules).

import { app, $ } from './state.js';
import { paint, tip } from './views.js';
import { itemCanvas } from './draw.js';
import { invNumbers } from './inventory.js';
import { solveInput } from './arrange.js';
import { createRun, extrasOf } from '../solve.js';
import { itemOutline } from '../core/items.js';
import { CELL } from '../core/collide.js';

const S = app.state;
let P = null, forLayout = null;      // the edit problem, and the layout object it was built for
let sel = -1;                        // selected instance
let drag = null;                     // {n, off: [dx, dy], pose, legal, moved}
let carry = -1;                      // unused instance being placed from the tray
let ghost = null;                    // {n, pose, legal} under the pointer while carrying
let undo = [], redo = [];

/** Can the layout be edited now? '' if so, else why not. */
export function whyNot() {
  const L = S.layout;
  if (!L || !L.placements) return 'Arrange first.';
  if (L.running) return 'Arranging…';
  if (L.stale) return 'The settings changed since this layout was made: Refine it first, then edit.';
  return '';
}

/** Forget the edit problem and history (a new solve, or the inputs changed). */
export function reset() { P = null; forLayout = null; sel = -1; drag = null; carry = -1; ghost = null; undo = []; redo = []; }

function problem() {
  if (whyNot()) return null;
  if (P && forLayout === S.layout) return P;
  const input = solveInput();
  if (!input) return null;
  const run = createRun(input, [], 0, S.layout.placements.map((p) => ({ id: p.id, copy: p.copy, x: p.x, y: p.y, rotDeg: p.rotDeg, locked: !!p.locked })));
  P = run.P;
  forLayout = S.layout;
  if (run.dropped.length) app.on.setStatus(`${run.dropped.length} placements no longer fit and were left out`, 'warn');
  return P;
}

const snapshotPoses = () => ({ poses: P.poses.slice(), locked: new Set(P.locked) });

/** After every change: the layout, stats and Difference map follow the problem. */
function commit(note) {
  const pl = P.layout();
  const area = pl.reduce((s, p) => s + P.prep[p.item].item.areaMm2, 0);
  S.layout.placements = pl;
  S.layout.snap = { ...(S.layout.snap || {}), placements: pl, used: pl.length, total: P.inst.length, coverage: area / (P.W * P.H), rmsDE: P.scorer.rmsDE(), J: P.scorer.J() };
  S.layout.extras = extrasOf(P);
  S.layout.edited = true;
  app.on.markDirty();
  app.on.afterEdit();
  if (note) app.on.setStatus(note);
}

function change(fn, note) {
  const before = snapshotPoses();
  if (fn() === false) return false;
  undo.push(before);
  if (undo.length > 200) undo.shift();
  redo = [];
  commit(note);
  return true;
}

function restore(state) {
  P.rebuild(state.poses);
  P.locked = new Set(state.locked);
  if (sel >= 0 && !P.poses[sel]) sel = -1;
  commit();
}

export function doUndo() { if (!problem() || !undo.length) return; redo.push(snapshotPoses()); restore(undo.pop()); app.on.setStatus('undone'); }
export function doRedo() { if (!problem() || !redo.length) return; undo.push(snapshotPoses()); restore(redo.pop()); app.on.setStatus('redone'); }

// ------------------------------------------------------------------ actions
const itemOf = (n) => P.prep[P.inst[n].i].item;
const labelOf = (n) => { const it = itemOf(n), num = invNumbers().get(it.id); return `${num ? `#${num}` : 'item'}${it.name ? ` ${it.name}` : ''}`; };

/** The instance under a canvas point (mm), by its mask. */
function instanceAt(x, y) {
  for (let n = 0; n < P.inst.length; n++) {
    const pose = P.poses[n];
    if (!pose) continue;
    const it = itemOf(n);
    const th = (P.layoutDeg(n) * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
    const dx = x - pose.ax * CELL, dy = y - pose.ay * CELL;
    const u = Math.floor(it.cx + (c * dx + s * dy) * it.pxPerMm), v = Math.floor(it.cy + (-s * dx + c * dy) * it.pxPerMm);
    if (u >= 0 && v >= 0 && u < it.w && v < it.h && it.mask[v * it.w + u]) return n;
  }
  return -1;
}

function turnStep(ev) {
  if (P.nTurns > 4 && P.step === 1) return ev && ev.altKey ? 1 : 15;
  return 1;
}

export function turn(dir, ev) {
  if (!problem() || sel < 0) return;
  if (P.locked.has(sel)) { app.on.setStatus('unlock it first (L)', 'warn'); return; }
  const p = P.poses[sel];
  const k = (((p.k + dir * turnStep(ev)) % P.nTurns) + P.nTurns) % P.nTurns;
  const q = { ...p, k };
  if (!P.legal(sel, q)) { app.on.setStatus('no room to turn it here', 'warn'); return; }
  change(() => P.set(sel, q), `turned ${labelOf(sel)}`);
}

export function toggleLock() {
  if (!problem() || sel < 0) return;
  const was = P.locked.has(sel);
  change(() => { if (was) P.locked.delete(sel); else P.locked.add(sel); }, `${was ? 'unlocked' : 'locked'} ${labelOf(sel)}`);
}

export function toTray() {
  if (!problem() || sel < 0) return;
  const n = sel;
  if (P.locked.has(n)) { app.on.setStatus('unlock it first (L)', 'warn'); return; }
  sel = -1;
  change(() => P.set(n, null), `${labelOf(n)} back to the tray`);
}

/** Pick an unused instance up from the tray (click again to put it back). */
export function pickUp(n) {
  if (!problem()) return;
  carry = carry === n ? -1 : n;
  sel = -1;
  ghost = null;
  app.on.setStatus(carry >= 0 ? `click the canvas to place ${labelOf(carry)} (R turns it, Escape cancels)` : '');
  refresh();
  paint();
}

// ------------------------------------------------------------------ pointer and keys (from the Layout view)
export const active = () => !whyNot();

export function down(x, y) {
  if (!problem()) return false;
  if (carry >= 0) {
    const pose = ghost && ghost.n === carry ? ghost.pose : P.anchor(x, y, 0);
    if (!P.legal(carry, pose)) { app.on.setStatus('it does not fit there: too close to another item or the edge', 'warn'); return true; }
    const n = carry;
    carry = -1; ghost = null; sel = n;
    change(() => P.set(n, pose), `placed ${labelOf(n)}`);
    return true;
  }
  const n = instanceAt(x, y);
  sel = n;
  if (n >= 0 && !P.locked.has(n)) {
    const p = P.poses[n];
    drag = { n, off: [x - p.ax * CELL, y - p.ay * CELL], pose: p, legal: true, moved: false };
  }
  refresh();
  paint();
  return true;
}

export function move(x, y) {
  if (!drag) return false;
  const p = P.poses[drag.n];
  const q = P.anchor(x - drag.off[0], y - drag.off[1], p.k);
  if (q.ax !== drag.pose.ax || q.ay !== drag.pose.ay) {
    drag.pose = q;
    drag.moved = true;
    drag.legal = P.legal(drag.n, q);
    paint();
  }
  return true;
}

export function up() {
  if (!drag) return false;
  const d = drag;
  drag = null;
  if (!d.moved) { paint(); return true; }
  if (!d.legal) { app.on.setStatus('not moved: too close to another item or off the canvas', 'warn'); paint(); return true; }
  change(() => P.set(d.n, d.pose), `moved ${labelOf(d.n)}`);
  return true;
}

export function hover(x, y, ev) {
  if (carry < 0 || !problem()) return false;
  const k = ghost && ghost.n === carry ? ghost.pose.k : 0;
  const pose = P.anchor(x, y, k);
  ghost = { n: carry, pose, legal: P.legal(carry, pose) };
  tip(ev, ghost.legal ? `place ${labelOf(carry)} here` : 'too close to another item or the edge');
  paint();
  return true;
}

export function key(ev) {
  if (!problem()) return false;
  const k = ev.key.toLowerCase();
  if (k === 'escape') { sel = -1; carry = -1; ghost = null; refresh(); paint(); return true; }
  if (k === 'r') {
    ev.preventDefault();
    if (carry >= 0 && ghost) {
      const kk = (((ghost.pose.k + (ev.shiftKey ? -1 : 1) * turnStep(ev)) % P.nTurns) + P.nTurns) % P.nTurns;
      ghost = { ...ghost, pose: { ...ghost.pose, k: kk } };
      ghost.legal = P.legal(carry, ghost.pose);
      paint();
    } else turn(ev.shiftKey ? -1 : 1, ev);
    return true;
  }
  if (k === 'l') { toggleLock(); return true; }
  if (k === 'delete' || k === 'backspace') { ev.preventDefault(); toTray(); return true; }
  return false;
}

// ------------------------------------------------------------------ drawing
const outlines = new Map();
function outlinePath(it) {
  let p = outlines.get(it);
  if (!p) {
    p = new Path2D();
    for (const L of (it.outline || (it.outline = itemOutline(it)))) {
      L.xs.forEach((x, i) => (i ? p.lineTo(x, L.ys[i]) : p.moveTo(x, L.ys[i])));
      p.closePath();
    }
    outlines.set(it, p);
  }
  return p;
}

function strokeAt(ctx, k, it, x, y, deg, color, dash, width) {
  ctx.save();
  ctx.translate(x * k, y * k);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.scale(k, k);
  ctx.lineWidth = width / k;
  ctx.setLineDash(dash ? dash.map((d) => d / k) : []);
  ctx.strokeStyle = color;
  ctx.stroke(outlinePath(it));
  ctx.restore();
}

function drawItemAt(ctx, k, it, x, y, deg, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x * k, y * k);
  ctx.rotate((deg * Math.PI) / 180);
  const s = k / it.pxPerMm;
  ctx.drawImage(itemCanvas(it), -it.cx * s, -it.cy * s, it.w * s, it.h * s);
  ctx.restore();
}

/** Selection, locks, and the item being dragged or placed, over the layout. dpr: device px per CSS px. */
export function paintOverlay(ctx, k, dpr) {
  if (!P || forLayout !== S.layout) {
    // not editing yet: still mark the locked items
    for (const p of S.layout.placements) if (p.locked) {
      const it = S.items.find((t) => t.id === p.id);
      if (it) strokeAt(ctx, k, it, p.x, p.y, p.rotDeg, '#5aa9ff', [5 * dpr, 3 * dpr], 2 * dpr);
    }
    return;
  }
  for (const n of P.locked) {
    const pose = P.poses[n];
    if (pose) strokeAt(ctx, k, itemOf(n), pose.ax * CELL, pose.ay * CELL, P.layoutDeg(n), '#5aa9ff', [5 * dpr, 3 * dpr], 2 * dpr);
  }
  if (sel >= 0 && P.poses[sel]) {
    const p = P.poses[sel];
    strokeAt(ctx, k, itemOf(sel), p.ax * CELL, p.ay * CELL, P.layoutDeg(sel), '#ffd84a', null, 3 * dpr);
  }
  const g = drag && drag.moved ? { n: drag.n, pose: drag.pose, legal: drag.legal } : ghost;
  if (g) {
    const it = itemOf(g.n), deg = P.degOf(g.n, g.pose.k);
    drawItemAt(ctx, k, it, g.pose.ax * CELL, g.pose.ay * CELL, deg, 0.75);
    strokeAt(ctx, k, it, g.pose.ax * CELL, g.pose.ay * CELL, deg, g.legal ? '#3ddc84' : '#ff4d4d', null, 2.5 * dpr);
  }
}

// ------------------------------------------------------------------ the panel: tools and the tray
export function refresh() {
  const why = whyNot();
  $('editBox').hidden = !S.layout;
  if (!S.layout) return;
  $('editNote').textContent = why || 'Click an item to select it; drag to move. R turns, L locks, Delete sends it to the tray.';
  const ready = !why && !!P && forLayout === S.layout;
  const has = ready && sel >= 0 && !!P.poses[sel];
  for (const id of ['editTurnL', 'editTurnR', 'editLock', 'editTray']) $(id).disabled = !has;
  $('editLock').textContent = has && P.locked.has(sel) ? 'Unlock' : 'Lock';
  $('editUndo').disabled = !(ready && undo.length);
  $('editRedo').disabled = !(ready && redo.length);
  // the tray: one card per unused instance, by number
  const tray = $('tray');
  if (why) { tray.innerHTML = ''; $('trayTitle').hidden = true; return; }
  const p = problem();
  const nums = invNumbers();
  const unused = [];
  p.poses.forEach((pose, n) => { if (!pose) unused.push(n); });
  unused.sort((a, b) => (nums.get(itemOf(a).id) || 1e9) - (nums.get(itemOf(b).id) || 1e9) || a - b);
  $('trayTitle').hidden = false;
  $('trayTitle').textContent = unused.length ? `Unused (${unused.length}): click one, then click the canvas` : 'Unused: none';
  tray.innerHTML = '';
  for (const n of unused) {
    const it = itemOf(n);
    const b = document.createElement('button');
    b.className = `trayitem${carry === n ? ' on' : ''}`;
    b.title = `${labelOf(n)}: pick up to place`;
    const c = itemCanvas(it), cv = document.createElement('canvas');
    const s = Math.min(1, 44 / Math.max(c.width, c.height));
    cv.width = Math.max(1, Math.round(c.width * s)); cv.height = Math.max(1, Math.round(c.height * s));
    cv.getContext('2d').drawImage(c, 0, 0, cv.width, cv.height);
    b.appendChild(cv);
    const num = nums.get(it.id);
    if (num) { const t = document.createElement('span'); t.textContent = num; b.appendChild(t); }
    b.addEventListener('click', () => pickUp(n));
    tray.appendChild(b);
  }
}

export function init() {
  $('editTurnL').addEventListener('click', (e) => turn(-1, e));
  $('editTurnR').addEventListener('click', (e) => turn(1, e));
  $('editLock').addEventListener('click', toggleLock);
  $('editTray').addEventListener('click', toTray);
  $('editUndo').addEventListener('click', doUndo);
  $('editRedo').addEventListener('click', doRedo);
  window.addEventListener('keydown', (e) => {
    if (S.view !== 'layout' || !(e.ctrlKey || e.metaKey) || /input|select|textarea/i.test(document.activeElement.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); doRedo(); }
  });
}
