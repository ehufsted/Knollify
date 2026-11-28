// Step 4: the build guide (core/guide.js) and the exports: PNG, SVG at true
// size, and the layout as JSON.

import { app, $, download, escapeHtml, canvasFromRGBA } from './state.js';
import { itemCanvas, layoutCanvas } from './draw.js';
import { preparedTarget } from './target.js';
import { invNumbers } from './inventory.js';
import { itemsSignature } from './arrange.js';
import { guideHTML, PAPERS, pageWindows, sheetRoom, outlinePath, coordinatesCSV } from '../core/guide.js';
import { itemOutline } from '../core/items.js';

const S = app.state;

const hasLayout = () => !!(S.layout && S.layout.placements.length && !S.layout.running);
/**
 * The layout's items are still the inventory's: nothing it places was deleted,
 * merged, split, re-detected or excluded since. Otherwise the guide would draw
 * shapes that are no longer (or never were) the objects on the table.
 */
const itemsCurrent = () => !!(S.layout && S.layout.made && S.layout.made.items === itemsSignature());

export function refresh() {
  const changed = hasLayout() && !itemsCurrent();
  const ok = hasLayout() && !changed;
  $('gUnused').checked = S.settings.guideUnused;
  for (const id of ['printGuide', 'exportPNG', 'exportSVG', 'exportCSV', 'exportJSON']) $(id).disabled = !ok;
  const paper = PAPERS[$('paper').value] || PAPERS.letter;
  const { pw, ph } = sheetRoom(paper);
  const n = pageWindows(S.canvas.widthMm, S.canvas.heightMm, pw, ph).windows.length;
  $('guideNote').textContent = changed
    ? 'The inventory changed since this layout was made: Refine it (or Arrange again) to print or export.'
    : ok
    ? `${n} sheet${n > 1 ? 's' : ''} at 1:1 on ${paper.label}. Print at 100% (actual size): every sheet has a 100 mm bar to check.`
    : 'Arrange first; the guide is made from the layout.';
}

function byId() { return new Map(S.items.map((t) => [t.id, t])); }

function scaledURL(src, maxPx, type = 'image/png') {
  const s = Math.min(1, maxPx / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * s)); c.height = Math.max(1, Math.round(src.height * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL(type, 0.9);
}

function outlineOf(it) { if (!it.outline) it.outline = itemOutline(it); return it.outline; }

/** The unused objects: each item's quantity minus the copies placed. */
function unusedList() {
  const placed = new Map();
  for (const p of S.layout.placements) placed.set(p.id, (placed.get(p.id) || 0) + 1);
  const out = [];
  for (const t of S.items) {
    if (t.excluded) continue;
    const left = (t.qty || 1) - (placed.get(t.id) || 0);
    for (let i = 0; i < left; i++) out.push(t);
  }
  return out;
}

function printGuide() {
  const items = byId();
  const nums = invNumbers();
  const fill = $('gFill').checked;
  const used = new Set(S.layout.placements.map((p) => p.id));
  const info = {};
  for (const id of used) {
    const it = items.get(id);
    const R = it.pxPerMm;
    const cv = itemCanvas(it);
    info[id] = {
      name: it.name, lenMm: it.lenMm, widMm: it.widMm, areaMm2: it.areaMm2, outline: outlineOf(it),
      thumb: scaledURL(cv, 120),
      img: { url: fill ? scaledURL(cv, Math.max(it.w, it.h) * Math.min(1, 6 / R)) : '', x: -it.cx / R, y: -it.cy / R, w: it.w / R, h: it.h / R },
    };
  }
  const thumbs = new Map();
  const unused = !S.settings.guideUnused ? [] : unusedList().map((t) => {
    if (!thumbs.has(t.id)) thumbs.set(t.id, scaledURL(itemCanvas(t), 80));
    return { num: nums.get(t.id), name: t.name, thumb: thumbs.get(t.id), lenMm: t.lenMm, widMm: t.widMm };
  });
  // the inventory photos, for the numbered "where is it" pages
  const shown = S.photos.filter((p) => p.rect && S.items.some((t) => t.photoId === p.id && nums.has(t.id)));
  const inventory = !$('gInventory').checked ? null : {
    photos: shown.map((p) => ({ name: p.name, url: scaledURL(p.rectCanvas || (p.rectCanvas = canvasFromRGBA(p.rect)), 1800, 'image/jpeg'), W: p.rect.width / p.pxPerMm, H: p.rect.height / p.pxPerMm })),
    // left out unless numbered: with "Unused items" unticked, only the placed ones are
    items: S.items.filter((t) => nums.has(t.id) && shown.some((p) => p.id === t.photoId)).map((t) => ({
      id: t.id, num: nums.get(t.id), name: t.name, photo: shown.findIndex((p) => p.id === t.photoId),
      x: (t.x0 + t.cx) / t.pxPerMm, y: (t.y0 + t.cy) / t.pxPerMm, outline: outlineOf(t),
    })),
  };
  const prev = layoutCanvas(S.layout.placements, items, S.canvas.widthMm, S.canvas.heightMm, S.canvas.bgHex, 1400);
  const tgt = preparedTarget(720);
  const html = guideHTML({
    W: S.canvas.widthMm, H: S.canvas.heightMm, units: S.units, paper: $('paper').value, title: S.name, bgHex: S.canvas.bgHex,
    placements: S.layout.placements, items: info, unused, numbers: Object.fromEntries(nums),
    previewURL: prev.toDataURL('image/jpeg', 0.9), targetURL: tgt ? tgt.canvas.toDataURL('image/jpeg', 0.9) : '',
    stats: { coverage: S.layout.snap ? S.layout.snap.coverage : 0, viewM: S.canvas.viewM },
    parts: {
      overview: $('gOverview').checked, layout: $('gLayout').checked, key: $('gKey').checked, inventory: !!inventory,
      coords: $('gCoords').checked, sheets: $('gSheets').checked,
    },
    inventory, fill,
  });
  const w = window.open('', '_blank');
  if (!w) { app.on.setStatus('the browser blocked the new window: allow pop-ups for this page', 'bad'); return; }
  w.document.write(html + '<script>addEventListener("load", () => setTimeout(() => print(), 400));<\/script>');
  w.document.close();
}

function exportPNG() {
  const items = byId();
  const lay = layoutCanvas(S.layout.placements, items, S.canvas.widthMm, S.canvas.heightMm, S.canvas.bgHex, 2400);
  let out = lay;
  if ($('pngSide').checked) {
    const t = preparedTarget(720);
    out = document.createElement('canvas');
    const gap = Math.round(lay.width * 0.04);
    out.width = lay.width * 2 + gap; out.height = lay.height;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(lay, 0, 0);
    if (t) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(t.canvas, lay.width + gap, 0, lay.width, lay.height); }
  }
  out.toBlob((b) => download(b, `${fileStem()}.png`), 'image/png');
}

function exportSVG() {
  const items = byId();
  const used = [...new Set(S.layout.placements.map((p) => p.id))];
  const defs = used.map((id) => {
    const it = items.get(id), R = it.pxPerMm;
    return `<image id="im-${escapeHtml(id)}" href="${scaledURL(itemCanvas(it), Math.max(it.w, it.h))}" x="${-it.cx / R}" y="${-it.cy / R}" width="${it.w / R}" height="${it.h / R}"/>`;
  }).join('\n');
  const body = S.layout.placements.map((p) => {
    const it = items.get(p.id);
    return `<g id="item-${escapeHtml(p.id)}${p.copy ? `-${p.copy}` : ''}" transform="translate(${p.x} ${p.y}) rotate(${p.rotDeg.toFixed(2)})">` +
      `<title>#${invNumbers().get(p.id)}${it.name ? ` ${escapeHtml(it.name)}` : ''}</title><use href="#im-${escapeHtml(p.id)}"/><path d="${outlinePath(outlineOf(it))}" fill="none" stroke="#000" stroke-width="0.25"/></g>`;
  }).join('\n');
  const W = S.canvas.widthMm, H = S.canvas.heightMm;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">\n` +
    `<defs>\n${defs}\n</defs>\n<rect width="${W}" height="${H}" fill="${S.canvas.bgHex}"/>\n${body}\n</svg>\n`;
  download(svg, `${fileStem()}.svg`, 'image/svg+xml');
}

function exportJSON() {
  const items = byId();
  const out = {
    app: 'Knollify', kind: 'layout', units: 'mm',
    canvas: { width: S.canvas.widthMm, height: S.canvas.heightMm, color: S.canvas.bgHex },
    note: 'x, y: the item centroid from the canvas top-left, mm; rotDeg: clockwise turn from the item as photographed',
    placements: S.layout.placements.map((p) => ({ id: p.id, number: invNumbers().get(p.id), name: items.get(p.id).name, copy: p.copy, x: +p.x.toFixed(2), y: +p.y.toFixed(2), rotDeg: +p.rotDeg.toFixed(2) })),
  };
  download(JSON.stringify(out, null, 1), `${fileStem()}.layout.json`, 'application/json');
}

const fileStem = () => (S.name || 'knollify').replace(/[^\w.-]+/g, '_');

export function init() {
  $('printGuide').addEventListener('click', printGuide);
  $('exportPNG').addEventListener('click', exportPNG);
  $('exportSVG').addEventListener('click', exportSVG);
  $('exportJSON').addEventListener('click', exportJSON);
  $('exportCSV').addEventListener('click', () => {
    const names = Object.fromEntries(S.items.map((t) => [t.id, t.name]));
    download(coordinatesCSV(S.layout.placements, Object.fromEntries(invNumbers()), names, S.units), `${fileStem()}.coordinates.csv`, 'text/csv');
  });
  $('paper').addEventListener('change', refresh);
  $('gUnused').addEventListener('change', () => {
    S.settings.guideUnused = $('gUnused').checked;
    app.on.markDirty();
    app.on.refreshAll();    // the numbers in every view change with it
  });
}
