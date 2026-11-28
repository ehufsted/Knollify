// Printed corner markers: four of them, one at each corner of the background,
// give the photo both its scale and its perspective in one go.
//
// THE MARKER. On a white paper square (MARKER.paper mm, cut out along the
// dashed line), a black square (MARKER.outer) with a white square hole
// (MARKER.hole) and a small black dot (MARKER.dot) at the centre. The white
// paper keeps the black square findable on any background, dark ones included;
// the dot is what a person measures to, centre to centre.
//
// FINDING THEM. Dark pixels (darker than their surroundings by a margin) are
// split into connected regions. A marker's black square is a region with
// exactly the right kind of hole: its filled area is mostly black, the hole is
// about (hole/outer)² of the filled area, and the hole sits at the centre. That
// survives perspective (ratios of areas are nearly kept) and lighting. Objects
// are assumed to have no holes, so they do not pass. Of the regions that do,
// the four most alike in size are the markers.
//
// The rectangle their centres span is what the user measures and enters. The
// corners of the warped photo still hold the markers themselves, so
// segmentation ignores a disc of MARKER.clear mm around each corner.

import { scaleRGBA } from './homography.js';
import { labelComponents, fillHoles } from './raster.js';
import { orderCorners } from './homography.js';

export const MARKER = { paper: 50, outer: 30, hole: 14, dot: 4, clear: 36 };

/**
 * A printable page with four markers at true size, and the instructions.
 * @param {{w:number, h:number, label:string}} paper  mm
 */
export function markerSheetHTML(paper) {
  const { paper: P, outer: O, hole: Hh, dot: D } = MARKER;
  const one = (x, y, n) => `<g transform="translate(${x} ${y})">
    <rect x="0" y="0" width="${P}" height="${P}" fill="#fff" stroke="#999" stroke-width="0.3" stroke-dasharray="2 1.5"/>
    <rect x="${(P - O) / 2}" y="${(P - O) / 2}" width="${O}" height="${O}" fill="#000"/>
    <rect x="${(P - Hh) / 2}" y="${(P - Hh) / 2}" width="${Hh}" height="${Hh}" fill="#fff"/>
    <circle cx="${P / 2}" cy="${P / 2}" r="${D / 2}" fill="#000"/>
    <text x="2" y="${P - 2}" font-size="3" fill="#888" font-family="sans-serif">${n}</text>
  </g>`;
  const gap = 15;
  const W = 2 * P + gap, H = 2 * P + gap;
  return `<!doctype html><meta charset="utf-8"><title>Knollify corner markers</title>
<style>
  @page { size: ${paper.w}mm ${paper.h}mm; margin: 12mm; }
  body { font: 11pt/1.45 system-ui, sans-serif; margin: 0; color: #111; }
  h1 { font-size: 15pt; margin: 0 0 4mm; } li { margin: 1mm 0; }
  svg { display: block; margin: 6mm 0; }
  .ruler text { font: 3px sans-serif; }
</style>
<h1>Knollify corner markers</h1>
<ol>
  <li>Print at <b>100% / actual size</b> (not "fit to page"). The bar below must measure exactly 100 mm.</li>
  <li>Cut out the four squares along the dashed lines.</li>
  <li>Lay one at each corner of your background, roughly square to each other. Keep objects at least
      ${MARKER.clear} mm away from every marker's centre.</li>
  <li>Measure the distance between the <b>centre dots</b>: across (top edge) and down (left edge).
      Enter them in Knollify as the marker spacing.</li>
  <li>Photograph from as straight above as you can, with all four markers in the frame.</li>
</ol>
<svg width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">
  ${one(0, 0, 'TL')}${one(P + gap, 0, 'TR')}${one(0, P + gap, 'BL')}${one(P + gap, P + gap, 'BR')}
</svg>
${rulerSVG(100)}
<script>addEventListener('load', () => setTimeout(() => print(), 300));</script>`;
}

/** A true-size test bar of `mm` with 10 mm ticks, as inline SVG. */
export function rulerSVG(mm) {
  let ticks = '';
  for (let x = 0; x <= mm; x += 10) ticks += `<line x1="${x}" y1="0" x2="${x}" y2="${x % 50 ? 3 : 5}" stroke="#000" stroke-width="0.3"/>` +
    `<text x="${x}" y="8.5" text-anchor="middle">${x}</text>`;
  return `<svg class="ruler" width="${mm + 6}mm" height="10mm" viewBox="-3 0 ${mm + 6} 10">` +
    `<line x1="0" y1="0" x2="${mm}" y2="0" stroke="#000" stroke-width="0.5"/>${ticks}</svg>`;
}

/**
 * Find the four markers in a photo.
 * @param {{width, height, data}} rgba
 * @returns {{corners: number[][], sizePx: number} | {error: string, found: number}}
 *   corners in TL, TR, BR, BL order, full-resolution pixel coordinates; sizePx
 *   the black square's mean side in pixels
 */
export function detectMarkers(rgba, maxDim = 1600) {
  const f = Math.min(1, maxDim / Math.max(rgba.width, rgba.height));
  const img = f < 1 ? scaleRGBA(rgba, f) : rgba;
  const { width: w, height: h, data } = img;
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = (0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2]) / 255;

  // local mean through an integral image
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += L[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 24));
  const dark = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      const mean = s / ((x1 - x0) * (y1 - y0));
      dark[y * w + x] = L[y * w + x] < mean - 0.12 && L[y * w + x] < 0.45 ? 1 : 0;
    }
  }

  const { labels, count, areas, boxes } = labelComponents(dark, w, h, true);
  const want = (MARKER.hole / MARKER.outer) ** 2;
  const cands = [];
  for (let k = 1; k <= count; k++) {
    const A = areas[k - 1];
    if (A < 40) continue;
    const [x0, y0, x1, y1] = boxes[k - 1];
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < 6 || bh < 6 || bw > 4 * bh || bh > 4 * bw) continue;
    const sub = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) sub[y * bw + x] = labels[(y + y0) * w + x + x0] === k ? 1 : 0;
    const filled = fillHoles(sub, bw, bh);
    let F = 0, fx = 0, fy = 0, Hn = 0, hx = 0, hy = 0;
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const p = y * bw + x;
        if (!filled[p]) continue;
        F++; fx += x; fy += y;
        if (!sub[p]) { Hn++; hx += x; hy += y; }
      }
    }
    if (!Hn) continue;
    const ratio = Hn / F;
    if (ratio < want * 0.45 || ratio > want * 1.9) continue;
    if (F / (bw * bh) < 0.42) continue;
    const cx = fx / F, cy = fy / F;
    if (Math.hypot(hx / Hn - cx, hy / Hn - cy) > 0.12 * Math.sqrt(F)) continue;
    cands.push({ F, x: (x0 + cx + 0.5) / f, y: (y0 + cy + 0.5) / f });
  }
  if (cands.length < 4) return { error: `found ${cands.length} of the 4 corner markers`, found: cands.length };
  cands.sort((a, b) => a.F - b.F);
  let best = null;
  for (let i = 0; i + 4 <= cands.length; i++) {
    const spread = cands[i + 3].F / cands[i].F;
    // prefer the most alike; between equally alike sets, the larger
    if (!best || spread < best.spread - 1e-9 || (Math.abs(spread - best.spread) < 0.05 && i > best.i)) best = { i, spread };
  }
  if (best.spread > 4) return { error: 'found marker-like shapes, but no four of a similar size', found: cands.length };
  const four = cands.slice(best.i, best.i + 4);
  const sizePx = four.reduce((s, c) => s + Math.sqrt(c.F), 0) / 4 / f;
  return { corners: orderCorners(four.map((c) => [c.x, c.y])), sizePx };
}
