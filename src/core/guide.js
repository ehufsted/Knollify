// The printable build guide: one self-contained HTML page, opened in its own
// window and saved as PDF through the browser's print dialog (no PDF library).
//
//   overview    the layout and the target, canvas size, stats, and a map of
//               the sheets
//   layout      the whole layout on one page, every item outlined and numbered
//   key         every placed item by number: picture, name, size, turn, step;
//               then the unused items
//   inventory   each inventory photo with every item outlined and labelled with
//               its number, to find the objects by (unused ones dashed)
//
// ONE NUMBER PER OBJECT. Every page labels an object with its INVENTORY
// number (core/items.js's inventoryNumbers: reading order in the inventory
// photos), so a number read off a sheet is found in the photo by reading it
// like a page. Copies of an item share its number. The build order is separate:
// the steps list inventory numbers in the order to place them.
//   steps       the build order, centre outward, a few items per step
//   coords      each item's centre (from the canvas's top-left) and turn, for
//               measuring instead of using the sheets
//   sheets      the canvas at 1:1, split into pages that overlap by OVERLAP mm.
//               Each shows item outlines (optionally filled with the item's
//               photo), numbers, a faint 50 mm grid in canvas coordinates to
//               line pages up by, crop marks, and a 100 mm test bar.
//
// PAGES ARE SIZED IN mm, and the sheets only stay 1:1 printed at 100% ("actual
// size", not "fit to page"); the test bar says whether they did.
//
// TWO KINDS OF PAGE. Diagrams (overview, one-page layout, inventory photos,
// sheets) are FIXED: exactly one sheet of paper each, laid out to fit it.
// Lists (key, build steps, coordinates) FLOW: they run onto as many sheets as
// they need, a table's header repeating on each, and no row split across two.
// The paper margin is the @page margin, so a flowing list keeps it on every
// sheet it runs onto. DOM-free: the
// app passes the pictures (data URLs) in.

import { rulerSVG } from './markers.js';
import { lenNum, lenText } from './units.js';

export const PAPERS = {
  letter: { w: 215.9, h: 279.4, label: 'Letter' },
  a4: { w: 210, h: 297, label: 'A4' },
};
const MARGIN = 9;       // mm, all round
const CAPTION = 8;      // mm at the top of a page for its caption
const FOOT = 13;        // mm at the bottom of a sheet for the test bar
export const OVERLAP = 12;
const STEP_SIZE = 6;    // items per build step

/** How a w × h canvas splits onto pages with pw × ph of room: {cols, rows, windows}. */
export function pageWindows(w, h, pw, ph) {
  const split = (len, room) => {
    if (len <= room + 1e-6) return [[0, len]];
    const n = Math.ceil((len - OVERLAP) / (room - OVERLAP));
    const step = (len - room) / (n - 1);
    return [...Array(n).keys()].map((i) => [i * step, i * step + room]);
  };
  const xs = split(w, pw), ys = split(h, ph);
  const windows = [];
  ys.forEach((y, r) => xs.forEach((x, c) => windows.push({ r, c, x0: x[0], x1: x[1], y0: y[0], y1: y[1] })));
  return { cols: xs.length, rows: ys.length, windows };
}

export const sheetName = (r, c) => `${String.fromCharCode(65 + (c % 26))}${r + 1}`;

/** Sheet room on a paper, mm. */
export function sheetRoom(paper) {
  return { pw: paper.w - 2 * MARGIN, ph: paper.h - 2 * MARGIN - CAPTION - FOOT };
}

/** Build order: centre outward. Returns placements with `seq` (1, 2, ...) and `step`, in that order. */
export function buildOrder(placements, W, H) {
  const cx = W / 2, cy = H / 2;
  return placements.slice()
    .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy) || a.n - b.n)
    .map((p, i) => ({ ...p, seq: i + 1, step: Math.floor(i / STEP_SIZE) + 1 }));
}

export const escapeXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (v) => (Math.round(v * 100) / 100).toString();

/** An item's outline loops as one SVG path, in its own mm frame. */
export function outlinePath(loops) {
  return loops.map((L) => 'M' + L.xs.map((x, i) => `${f2(x)} ${f2(L.ys[i])}`).join('L') + 'Z').join('');
}

/**
 * @param {object} o
 *   W, H: canvas mm; units; paper ('letter'|'a4'); title; bgHex
 *   placements: [{n, id, x, y, rotDeg, copy}] (mm, degrees)
 *   items: {id: {name, lenMm, widMm, areaMm2, outline (loops), img: {url, x, y, w, h} (mm, local frame), thumb (url)}}
 *   numbers: {id: inventory number}
 *   unused: [{num, name, thumb, lenMm, widMm}]
 *   previewURL, targetURL; stats: {rmsDE, coverage, viewM}
 *   inventory: {photos: [{name, url, W, H}] (mm), items: [{id, num, name, photo (index), x, y (centroid, photo mm), outline}]}
 *   parts: {overview, layout, key, inventory, steps, coords, sheets} booleans
 *   fill: true = item photos on the sheets and the one-page layout
 */
export function guideHTML(o) {
  const paper = PAPERS[o.paper] || PAPERS.letter;
  const u = o.units === 'in' ? 'in' : 'mm';
  const L = (mm, dp) => lenNum(mm, u, dp);
  const parts = { overview: true, layout: true, key: true, inventory: true, steps: true, coords: true, sheets: true, ...(o.parts || {}) };
  const order = buildOrder(o.placements, o.W, o.H);
  for (const p of order) p.num = o.numbers && o.numbers[p.id] ? o.numbers[p.id] : p.seq;
  const named = Object.values(o.items).some((it) => it.name);   // the Item column only when something has a name
  const label = (p) => `#${p.num}${o.items[p.id].name ? ` ${escapeXml(o.items[p.id].name)}` : ''}`;
  const { pw, ph } = sheetRoom(paper);
  const pages = pageWindows(o.W, o.H, pw, ph);
  const out = [];
  /** A page: `fixed` = exactly one sheet of paper; otherwise it flows onto as many as it needs. */
  const page = (caption, body, cls = '') => out.push(`<section class="page ${cls}"><div class="cap">${escapeXml(caption)}</div><div class="body">${body}</div></section>`);
  const title = o.title || 'Knollify build guide';
  const steps = order.length ? order[order.length - 1].step : 0;
  const fullH = paper.h - 2 * MARGIN - CAPTION - 9;   // room for a one-page diagram under a heading line

  // each item's picture once, shared by every diagram through <use>
  if (o.fill && (parts.sheets || parts.layout)) {
    out.push(`<svg width="0" height="0" style="position:absolute"><defs>${Object.entries(o.items).map(([id, it]) =>
      `<image id="im-${escapeXml(id)}" href="${it.img.url}" x="${f2(it.img.x)}" y="${f2(it.img.y)}" width="${f2(it.img.w)}" height="${f2(it.img.h)}" preserveAspectRatio="none"/>`).join('')}</defs></svg>`);
  }

  /** Placed items' outlines (and pictures), then their numbered labels, in canvas mm; fs(item) = label size. */
  const placedSVG = (list, fs) => list.map((p) => {
    const it = o.items[p.id];
    return `<g transform="translate(${f2(p.x)} ${f2(p.y)}) rotate(${f2(p.rotDeg)})">${o.fill ? `<use href="#im-${escapeXml(p.id)}"/>` : ''}<path d="${outlinePath(it.outline)}" class="ol"/></g>`;
  }).join('') + list.map((p) => {
    const f = fs(o.items[p.id]);
    return `<g class="lab"><circle cx="${f2(p.x)}" cy="${f2(p.y)}" r="${f2(f * 0.75)}"/><text x="${f2(p.x)}" y="${f2(p.y)}" font-size="${f2(f)}">${p.num}</text></g>`;
  }).join('');

  if (parts.overview) {
    const map = pages.windows.map((w) => `<rect x="${f2(w.x0)}" y="${f2(w.y0)}" width="${f2(w.x1 - w.x0)}" height="${f2(w.y1 - w.y0)}" fill="none" stroke="#c33" stroke-width="${f2(o.W / 300)}"/>` +
      `<text x="${f2(w.x0 + Math.min(o.W, o.H) / 60)}" y="${f2(w.y0 + Math.min(o.W, o.H) / 60)}" font-size="${f2(Math.min(o.W, o.H) / 14)}" dominant-baseline="hanging" fill="#c33">${sheetName(w.r, w.c)}</text>`).join('');
    page(`${title} — overview`, [
      `<h1>${escapeXml(title)}</h1>`,
      `<p>Canvas ${lenText(o.W, u, u === 'in' ? 2 : 0)} × ${lenText(o.H, u, u === 'in' ? 2 : 0)}, canvas color <span class="sw" style="background:${o.bgHex}"></span> ${o.bgHex}. ` +
        `${order.length} items placed${o.unused && o.unused.length ? `, ${o.unused.length} unused` : ''}, in ${steps} steps; ` +
        `${o.stats ? `they cover ${Math.round(100 * o.stats.coverage)}% of the canvas. Designed to be seen from about ${o.stats.viewM} m.` : ''}</p>`,
      '<div class="pair">',
      o.previewURL ? `<figure><img src="${o.previewURL}" alt="layout"><figcaption>The layout</figcaption></figure>` : '',
      o.targetURL ? `<figure><img src="${o.targetURL}" alt="target"><figcaption>The target</figcaption></figure>` : '',
      '</div>',
      parts.sheets ? `<h2>Sheets</h2><p>${pages.windows.length} sheet${pages.windows.length > 1 ? 's' : ''} (${pages.cols} across × ${pages.rows} down) at 1:1 on ${paper.label}. ` +
        `Print at <b>100% / actual size</b> and check each sheet's 100 mm bar with a ruler. Neighbouring sheets overlap by ${lenText(OVERLAP, u, u === 'in' ? 2 : 0)}: ` +
        'trim one, lay it over the other so the faint grid lines meet, and tape.</p>' +
        `<svg class="map" viewBox="${-o.W * 0.02} ${-o.H * 0.02} ${o.W * 1.04} ${o.H * 1.04}"><rect width="${o.W}" height="${o.H}" fill="${o.bgHex}" stroke="#000" stroke-width="${f2(o.W / 250)}"/>${map}</svg>` : '',
      '<h2>How to build</h2><ol><li>Tape the sheets together and lay them on your surface (or mark the canvas with the coordinate table).</li>' +
        '<li>Follow the steps, centre outward: each item has a number on the sheet and in the key.</li>' +
        '<li>Match each item to its outline; the key shows it turned the way it goes.</li><li>Slide the sheets out, or leave them under if the canvas is the paper.</li></ol>',
    ].join(''), 'fixed');
  }

  if (parts.layout && order.length) {
    const k = Math.min(pw / o.W, fullH / o.H);          // printed mm per canvas mm
    const fs = (it) => Math.max(2.4 / k, Math.min(3.6 / k, it.widMm * 0.5));
    page(`${title} — the layout on one page`,
      `<h2>The layout, numbered (${k < 1 ? `scaled to ${Math.round(k * 100)}%` : 'actual size'})</h2>` +
      `<svg class="whole" width="${f2(o.W * k)}mm" height="${f2(o.H * k)}mm" viewBox="0 0 ${f2(o.W)} ${f2(o.H)}" style="--k:${f2(k)}">` +
      `<rect width="${f2(o.W)}" height="${f2(o.H)}" class="canvas" fill="${o.fill ? o.bgHex : 'none'}"/>${placedSVG(order, fs)}</svg>`, 'fixed');
  }

  if (parts.key) {
    const anyCopy = order.some((p) => p.copy);
    const byNum = order.slice().sort((a, b) => a.num - b.num || a.copy - b.copy);
    const rows = byNum.map((p) => {
      const it = o.items[p.id];
      return `<tr><td class="n">${p.num}</td><td><div class="th"><img src="${it.thumb}" style="transform:rotate(${f2(p.rotDeg)}deg)" alt=""></div></td>` +
        `${named || p.copy ? `<td>${escapeXml(it.name)}${p.copy ? ` (copy ${p.copy + 1})` : ''}</td>` : ''}<td class="n">${L(it.lenMm, 1)} × ${L(it.widMm, 1)}</td>` +
        `<td class="n">${Math.round(p.rotDeg)}°</td><td class="n">${p.step}</td></tr>`;
    });
    const unused = (o.unused || []).map((t) => `<span class="un"><img src="${t.thumb}" alt=""> ${t.num ? `#${t.num} ` : ''}${escapeXml(t.name)}</span>`).join('');
    page(`${title} — item key`,
      `<table class="key"><thead><tr><th class="n">#</th><th>As placed</th>${named || anyCopy ? '<th>Item</th>' : ''}<th class="n">Size (${u})</th><th class="n">Turn</th><th class="n">Step</th></tr></thead><tbody>${rows.join('')}</tbody></table>` +
      (unused ? `<h2>Not used (${o.unused.length})</h2><div class="unused">${unused}</div>` : ''));
  }

  if (parts.inventory && o.inventory && o.inventory.photos.length) {
    const used = new Set(order.map((p) => p.id));
    o.inventory.photos.forEach((ph, pi) => {
      const its = o.inventory.items.filter((t) => t.photo === pi);
      if (!its.length) return;
      const k = Math.min(pw / ph.W, fullH / ph.H);
      const f = Math.max(2.6 / k, 1);
      const shapes = its.map((t) => `<path transform="translate(${f2(t.x)} ${f2(t.y)})" d="${outlinePath(t.outline)}" class="${used.has(t.id) ? 'iol' : 'iol spare'}" style="stroke-width:${f2(0.45 / k)}"/>`).join('');
      const labels = its.filter((t) => t.num).map((t) =>
        `<text x="${f2(t.x)}" y="${f2(t.y)}" font-size="${f2(f)}" class="ilab${used.has(t.id) ? '' : ' spare'}" style="stroke-width:${f2(0.9 / k)}">${t.num}</text>`).join('');
      const unused = its.filter((t) => !used.has(t.id)).length;
      page(`${title} — inventory${o.inventory.photos.length > 1 ? ` ${pi + 1} of ${o.inventory.photos.length}` : ''}: ${ph.name}`,
        `<h2>Where each item is: ${escapeXml(ph.name)}</h2>` +
        `<svg class="whole" width="${f2(ph.W * k)}mm" height="${f2(ph.H * k)}mm" viewBox="0 0 ${f2(ph.W)} ${f2(ph.H)}">` +
        `<image href="${ph.url}" width="${f2(ph.W)}" height="${f2(ph.H)}" preserveAspectRatio="none"/>${shapes}${labels}</svg>` +
        `<p class="small">Numbered in reading order, row by row, as on every page of this guide${o.inventory.photos.length > 1 ? ' (counting on from the previous photo)' : ''}` +
        `${unused ? `; the ${unused} with dashed outlines and grey numbers are not used in this layout` : ''}.</p>`, 'fixed invpage');
    });
  }

  if (parts.steps && order.length) {
    const list = [];
    for (let s = 1; s <= steps; s++) {
      const its = order.filter((p) => p.step === s);
      list.push(`<li><b>Step ${s}</b>: ${its.map(label).join(', ')}</li>`);
    }
    page(`${title} — build steps`, `<h2>Build steps (centre outward)</h2><ol class="steps">${list.join('')}</ol>`);
  }

  if (parts.coords && order.length) {
    {
      const rows = order.map((p) => `<tr><td class="n">${p.seq}</td><td class="n">${p.num}</td>${named ? `<td>${escapeXml(o.items[p.id].name)}</td>` : ''}<td class="n">${L(p.x, 1)}</td><td class="n">${L(p.y, 1)}</td><td class="n">${f2(p.rotDeg)}°</td></tr>`).join('');
      page(`${title} — coordinates`,
        `<p>Item centres (the middle of each object's area) measured from the canvas's top-left corner, x to the right and y down, in ${u}; the turn is clockwise from how the item lay in the inventory photo.</p>` +
        `<table class="coords"><thead><tr><th class="n">Order</th><th class="n">#</th>${named ? '<th>Item</th>' : ''}<th class="n">x</th><th class="n">y</th><th class="n">Turn</th></tr></thead><tbody>${rows}</tbody></table>`);
    }
  }

  if (parts.sheets) {
    for (const w of pages.windows) {
      const vw = w.x1 - w.x0, vh = w.y1 - w.y0;
      const grid = [];
      for (let x = Math.ceil(w.x0 / 50) * 50; x <= w.x1; x += 50) grid.push(`<line x1="${x}" y1="${f2(w.y0)}" x2="${x}" y2="${f2(w.y1)}"/><text x="${x + 1}" y="${f2(w.y0 + 3)}">${L(x, 0)}</text>`);
      for (let y = Math.ceil(w.y0 / 50) * 50; y <= w.y1; y += 50) grid.push(`<line x1="${f2(w.x0)}" y1="${y}" x2="${f2(w.x1)}" y2="${y}"/><text x="${f2(w.x0 + 1)}" y="${y - 1}">${L(y, 0)}</text>`);
      const its = order.filter((p) => {
        const r = Math.hypot(o.items[p.id].lenMm, o.items[p.id].widMm) / 2 + 2;
        return p.x + r > w.x0 && p.x - r < w.x1 && p.y + r > w.y0 && p.y - r < w.y1;
      });
      const shapes = placedSVG(its, (it) => Math.max(2.6, Math.min(7, it.widMm * 0.45)));
      const crop = [[w.x0, w.y0, 1, 1], [w.x1, w.y0, -1, 1], [w.x0, w.y1, 1, -1], [w.x1, w.y1, -1, -1]]
        .map(([x, y, sx, sy]) => `<path d="M${f2(x + sx * 6)} ${f2(y)}L${f2(x)} ${f2(y)}L${f2(x)} ${f2(y + sy * 6)}" class="crop"/>`).join('');
      page(`${title} — sheet ${sheetName(w.r, w.c)} of ${pages.cols}×${pages.rows} · x ${L(w.x0, 0)}–${L(w.x1, 0)}, y ${L(w.y0, 0)}–${L(w.y1, 0)} ${u}`,
        `<svg class="sheet" width="${f2(vw)}mm" height="${f2(vh)}mm" viewBox="${f2(w.x0)} ${f2(w.y0)} ${f2(vw)} ${f2(vh)}">` +
        `<rect x="0" y="0" width="${f2(o.W)}" height="${f2(o.H)}" class="canvas"/><g class="grid">${grid.join('')}</g>${shapes}${crop}</svg>` +
        `<div class="foot">${rulerSVG(100)}<span>Sheet ${sheetName(w.r, w.c)}: this bar must measure 100 mm.</span></div>`, 'fixed sheetpage');
    }
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(title)}</title><style>
  @page { size: ${paper.w}mm ${paper.h}mm; margin: ${MARGIN}mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 10pt/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; }
  .page { width: ${paper.w - 2 * MARGIN}mm; position: relative; break-after: page; }
  .page.fixed { height: ${paper.h - 2 * MARGIN}mm; overflow: hidden; }
  thead { display: table-header-group; }
  tr, ol.steps li, .un { break-inside: avoid; }
  h2 { break-after: avoid; }
  .cap { height: ${CAPTION}mm; font-size: 8pt; color: #555; }
  h1 { font-size: 16pt; margin: 0 0 3mm; } h2 { font-size: 12pt; margin: 5mm 0 2mm; }
  .pair { display: flex; gap: 5mm; justify-content: center; } figure { margin: 0; flex: 0 1 auto; text-align: center; } figure img { max-width: 100%; max-height: 92mm; border: 1px solid #ccc; }
  figcaption { font-size: 8pt; color: #555; }
  .sw { display: inline-block; width: 10pt; height: 10pt; border: 1px solid #0006; vertical-align: middle; }
  svg.map { display: block; margin: 0 auto; width: 100%; max-height: 62mm; }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  th { text-align: left; font-weight: 600; font-size: 8pt; color: #555; border-bottom: 1px solid #999; padding: 1mm; }
  td { border-bottom: 1px solid #ddd; padding: 0.6mm 1mm; vertical-align: middle; } td.n, th.n { text-align: right; }
  .th { width: 9mm; height: 9mm; display: flex; align-items: center; justify-content: center; }
  .th img { max-width: 9mm; max-height: 9mm; }
  .unused { display: flex; flex-wrap: wrap; gap: 2mm 5mm; } .un { font-size: 8pt; display: inline-flex; align-items: center; gap: 1mm; }
  .un img { max-width: 7mm; max-height: 7mm; }
  ol.steps li { margin: 1mm 0; }
  .sheet, svg.whole { display: block; }
  svg.whole { margin: 0 auto; overflow: visible; }
  svg.whole .canvas { stroke: #000; stroke-width: calc(0.4px / var(--k, 1)); }
  svg.whole .ol { fill: none; stroke: #000; stroke-width: calc(0.25px / var(--k, 1)); }
  svg.whole .lab circle { fill: #fff; fill-opacity: 0.85; stroke: #000; stroke-width: calc(0.2px / var(--k, 1)); }
  svg.whole .lab text { text-anchor: middle; dominant-baseline: central; font-weight: 700; }
  .iol { fill: none; stroke: #ffd400; } .iol.spare { stroke: #fff; stroke-dasharray: 2 1.5; opacity: 0.8; }
  .ilab.spare { fill: #777; }
  .ilab { text-anchor: middle; dominant-baseline: central; font-weight: 800; fill: #000; stroke: #fff; paint-order: stroke; stroke-linejoin: round; }
  p.small { font-size: 8pt; color: #555; margin: 2mm 0 0; }
  .sheet .canvas { fill: none; stroke: #000; stroke-width: 0.4; }
  .sheet .grid line { stroke: #9ab; stroke-width: 0.15; } .sheet .grid text { font-size: 2.2px; fill: #789; }
  .sheet .ol { fill: none; stroke: #000; stroke-width: 0.3; }
  .sheet .lab circle { fill: #fff; fill-opacity: 0.85; stroke: #000; stroke-width: 0.2; }
  .sheet .lab text { text-anchor: middle; dominant-baseline: central; font-weight: 700; fill: #000; }
  .sheet .crop { fill: none; stroke: #c00; stroke-width: 0.3; }
  .foot { position: absolute; left: 0; bottom: 0; display: flex; align-items: center; gap: 4mm; font-size: 8pt; color: #555; }
  .ruler text { font: 3px sans-serif; }
  @media screen {
    body { background: #888; }
    .page { box-sizing: content-box; padding: ${MARGIN}mm; background: #fff; margin: 6mm auto; box-shadow: 0 1mm 4mm #0005; min-height: ${paper.h - 2 * MARGIN}mm; }
    .foot { left: ${MARGIN}mm; bottom: ${MARGIN}mm; }
  }
</style></head><body>${out.join('\n')}</body></html>`;
}
