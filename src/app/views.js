// The stage: one canvas shared by the Photo, Target, Layout, Compare and
// Difference views (the Items view is a grid of cards instead).
//
// A view registers {size(), paint(ctx, k), empty(), down/move/up/wheel/hover}.
// size() gives its content in its own units (photo px, or canvas mm); the
// stage fits that to the available room at k CSS px per unit and hands every
// pointer event over in content units, so no view does its own fitting.

import { app, $, setSeg } from './state.js';

const views = {};
let fitK = 1;

export function registerView(name, v) { views[name] = v; }

export function currentView() { return views[app.state.view]; }

export function setView(name) {
  app.state.view = name;
  setSeg('viewSeg', 'view', name);
  $('photoCtl').hidden = name !== 'photo';
  $('layoutCtl').hidden = !['layout', 'compare'].includes(name);
  $('compareCtl').hidden = name !== 'compare';
  $('cmpAmt').hidden = $('cmpMode').value === 'side';
  paint();
}

export function paint() {
  const v = currentView();
  const grid = $('itemGrid'), wrap = $('wrap'), empty = $('emptyMsg');
  if (v.dom) {
    wrap.hidden = true;
    const msg = v.empty && v.empty();
    empty.hidden = !msg; if (msg) empty.innerHTML = msg;
    grid.hidden = !!msg;
    if (!msg) v.dom(grid);
    $('hint').textContent = v.hint ? v.hint() : '';
    return;
  }
  grid.hidden = true;
  const msg = v.empty && v.empty();
  if (msg) { wrap.hidden = true; empty.hidden = false; empty.innerHTML = msg; $('hint').textContent = ''; return; }
  empty.hidden = true; wrap.hidden = false;
  const { w, h } = v.size();
  const stage = $('stage');
  const roomW = Math.max(100, stage.clientWidth - 28), roomH = Math.max(100, stage.clientHeight - 28);
  fitK = Math.min(roomW / w, roomH / h);
  const dpr = window.devicePixelRatio || 1;
  const c = $('view');
  c.style.width = `${Math.round(w * fitK)}px`;
  c.style.height = `${Math.round(h * fitK)}px`;
  c.width = Math.round(w * fitK * dpr);
  c.height = Math.round(h * fitK * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.filter = 'none';
  v.paint(ctx, fitK * dpr, fitK);
  c.classList.toggle('pick', !!(v.cursor && v.cursor() === 'pick'));
  $('hint').textContent = v.hint ? v.hint() : '';
}

/** Pointer position in the current view's content units. */
function at(ev) {
  const r = $('view').getBoundingClientRect();
  return [(ev.clientX - r.left) / fitK, (ev.clientY - r.top) / fitK];
}

export function bindStage() {
  const c = $('view');
  let dragging = false;
  c.addEventListener('pointerdown', (ev) => {
    const v = currentView();
    if (!v.down) return;
    dragging = true;
    try { c.setPointerCapture(ev.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
    v.down(...at(ev), ev);
  });
  c.addEventListener('pointermove', (ev) => {
    const v = currentView();
    if (dragging && v.move) v.move(...at(ev), ev);
    else if (!dragging && v.hover) v.hover(...at(ev), ev);
  });
  const up = (ev) => {
    if (!dragging) return;
    dragging = false;
    const v = currentView();
    if (v.up) v.up(...at(ev), ev);
  };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', up);
  c.addEventListener('pointerleave', () => { $('tip').hidden = true; });
  c.addEventListener('wheel', (ev) => {
    const v = currentView();
    if (!v.wheel) return;
    ev.preventDefault();
    v.wheel(...at(ev), ev);
  }, { passive: false });
  c.addEventListener('keydown', (ev) => { const v = currentView(); if (v.key) v.key(ev); });
  for (const b of $('viewSeg').querySelectorAll('button')) b.addEventListener('click', () => setView(b.dataset.view));
  let t;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(paint, 120); });
}

/** A tooltip near the pointer. */
export function tip(ev, text) {
  const el = $('tip');
  if (!text) { el.hidden = true; return; }
  el.textContent = text;
  el.hidden = false;
  el.style.left = `${ev.clientX + 14}px`;
  el.style.top = `${ev.clientY + 12}px`;
}
