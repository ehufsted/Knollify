// The target crop, the canvas-color suggestion, the project file and the
// build guide.

import { section, check, num, makeRGBA, synthItems } from './runner.js';
import { cropWindow, renderTarget, suggestSize, coverage } from '../src/core/target.js';
import { suggestCanvasColor } from '../src/core/background.js';
import { projectJSON, parseProject } from '../src/core/project.js';
import { pageWindows, coordinatesCSV, byNumber, guideHTML, sheetRoom, PAPERS, OVERLAP } from '../src/core/guide.js';
import { processPhoto } from '../src/photo.js';
import { synthPhoto } from '../src/core/synth.js';
import { encodeRLE } from '../src/core/raster.js';
import { itemOutline, inventoryNumbers } from '../src/core/items.js';
import { CALIB_DEFAULT, WB_DEFAULT } from '../src/core/project.js';
import { SEG_DEFAULTS } from '../src/core/segment.js';
import { hexToLinear, rgbToOKLab, deltaE } from '../src/core/color.js';

export function run() {
  section('core.output', 'The crop keeps the canvas shape inside the picture; the suggested canvas color is the dominant color the items cannot make; a project survives save and load with every item\'s pixels; the sheets cover the canvas with the stated overlap.');

  // crop
  const win = cropWindow(1000, 500, 300, 300, { cx: 0.9, cy: 0.5, zoom: 1 });
  check('a square crop of a wide picture is as tall as the picture and stays inside it', win.h === 500 && win.w === 500 && win.x + win.w <= 1000 && win.x >= 0, `window ${num(win.x, 0)},${num(win.y, 0)} ${num(win.w, 0)}×${num(win.h, 0)}`);
  const t = renderTarget(makeRGBA(100, 100, () => [128, 128, 128]), { x: 0, y: 0, w: 100, h: 100 }, 20, 20, { brightness: 2 });
  check('brightness ×2 doubles linear light', Math.abs(t.data[0] - 175) <= 2, `grey 128 -> ${t.data[0]}`);
  const s = suggestSize(1000, 100, 50, 0.5);
  check('the suggested canvas gives the asked-for coverage at the same shape', Math.abs(coverage(1000, s.W, s.H) - 0.5) < 0.05 && Math.abs(s.W / s.H - 2) < 0.1, `${s.W}×${s.H}, coverage ${num(coverage(1000, s.W, s.H), 3)}`);

  // canvas color: a target that is 70% blue and 30% items' red, items covering 30% -> blue
  const tgt = makeRGBA(80, 80, (x) => (x < 24 ? [200, 40, 40] : [40, 70, 200]));
  const r = suggestCanvasColor(tgt, [hexToLinear('#c82828')], 0.3, { wL: 1, wC: 1 });
  const dBlue = deltaE(rgbToOKLab(...hexToLinear(r.hex)), rgbToOKLab(...hexToLinear('#2846c8')));
  check('the suggested canvas color is the part of the target the items cannot make', dBlue < 8, `suggested ${r.hex}, ΔE ${num(dBlue, 1)} from the blue`);

  // project round trip, through the real photo pipeline
  const ph = synthPhoto('bricks', 3, { count: 20 });
  const photo = { id: 'pA', short: 'A', calib: { ...CALIB_DEFAULT(), method: 'scale', scale: { kind: 'width', dpi: 300, widthMm: ph.widthMm } }, seg: { ...SEG_DEFAULTS }, wb: WB_DEFAULT() };
  const first = processPhoto(ph.rgba, photo);
  first.items[0].name = 'Renamed'; first.items[0].qty = 3; first.items[1].excluded = true;
  const proj = {
    name: 'Test', units: 'in',
    photos: [{ id: 'pA', name: 'bricks', src: { kind: 'sample', name: 'bricks', seed: 3 }, calib: photo.calib, seg: photo.seg, wb: photo.wb }],
    items: first.items.map((it) => ({ id: it.id, photoId: 'pA', name: it.name, qty: it.qty, excluded: it.excluded, x0: it.x0, y0: it.y0, w: it.w, h: it.h, mask: encodeRLE(it.mask) })),
    target: { src: { kind: 'sample', name: 'rhino' }, crop: { cx: 0.4, cy: 0.5, zoom: 1.5 }, adjust: { brightness: 1.2, contrast: 1, saturation: 0.8, blurMm: 3 } },
    canvas: { widthMm: 420, heightMm: 300, bgHex: '#123456', viewM: 3 },
    settings: { rotation: 'snap', snapDeg: 30, gapMm: 1.5, overhangPct: 10, matching: 'blend', blend: 0.3, pipeline: 'greedy', effort: 'quick', seed: 9 },
    layout: { placements: [{ id: first.items[0].id, copy: 0, x: 50, y: 60, rotDeg: 30 }, { id: 'gone', copy: 0, x: 1, y: 1, rotDeg: 0 }] },
  };
  const { project: back, problems } = parseProject(projectJSON(proj));
  check('settings, canvas, target and units come back as saved', back.units === 'in' && back.canvas.bgHex === '#123456' && back.settings.snapDeg === 30 && back.settings.rotation === 'snap' && back.target.crop.zoom === 1.5 && back.target.adjust.blurMm === 3,
    `${problems.length} problem(s): ${problems.join('; ')}`);
  check('a placement of a missing item is dropped with a reason', back.layout.placements.length === 1 && problems.some((p) => /missing items/.test(p)));
  const again = processPhoto(synthPhoto('bricks', 3, { count: 20 }).rgba, photo, back.items);
  const same = again.items.length === first.items.length && again.items.every((it, i) => it.areaMm2 === first.items[i].areaMm2 && it.rgba.every((v, j) => v === first.items[i].rgba[j]));
  check('reopened, every item is cut again with identical pixels, names and fixes', same && again.items[0].name === 'Renamed' && again.items[0].qty === 3 && again.items[1].excluded,
    `${again.items.length} items`);
  let refused = 0;
  for (const bad of ['{', '{"app":"Other"}', JSON.stringify({ app: 'Knollify', version: 99 })]) { try { parseProject(bad); } catch { refused++; } }
  check('foreign, damaged and too-new files are refused with a message', refused === 3);

  // guide
  const paper = PAPERS.letter, { pw, ph: phh } = sheetRoom(paper);
  const pages = pageWindows(700, 500, pw, phh);
  let covered = true;
  for (let x = 0.5; x < 700; x += 7) for (let y = 0.5; y < 500; y += 7) if (!pages.windows.some((w) => x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1)) covered = false;
  const ov = pages.cols > 1 ? pages.windows[0].x1 - pages.windows[1].x0 : OVERLAP;
  check('the sheets cover the whole canvas, overlapping by at least the stated amount', covered && ov >= OVERLAP - 1e-9 && pages.windows.every((w) => w.x1 - w.x0 <= pw + 1e-9 && w.y1 - w.y0 <= phh + 1e-9),
    `${pages.cols}×${pages.rows} sheets, overlap ${num(ov, 1)} mm`);
  const { items } = synthItems();
  const pl = items.slice(0, 9).map((it, n) => ({ n, id: it.id, copy: 0, x: 40 + 70 * (n % 3), y: 40 + 70 * Math.floor(n / 3), rotDeg: 15 * n }));
  const csv = coordinatesCSV(pl, Object.fromEntries(pl.map((p, i) => [p.id, 9 - i])), { [pl[8].id]: 'a "quoted", name' }, 'mm').trim().split('\r\n');
  check('the coordinates CSV has a header and one row per object, in number order, names quoted',
    csv.length === 10 && csv[1] === `1,"a ""quoted"", name",1,${pl[8].x.toFixed(1)},${pl[8].y.toFixed(1)},${pl[8].rotDeg.toFixed(2)}` && csv[9].startsWith('9,'), csv[1]);
  const info = Object.fromEntries(items.slice(0, 9).map((it) => [it.id, { name: it.name, lenMm: it.lenMm, widMm: it.widMm, areaMm2: it.areaMm2, outline: itemOutline(it), thumb: 'data:image/png;base64,', img: { url: '', x: 0, y: 0, w: 1, h: 1 } }]));
  const html = guideHTML({ W: 220, H: 220, units: 'mm', paper: 'a4', placements: pl, items: info, unused: [], bgHex: '#ffffff' });
  // a placement whose item has no number is numbered after the highest, never borrowing another's
  const partial = Object.fromEntries(pl.slice(0, 8).map((p, i) => [p.id, i + 1]));
  const nums9 = byNumber(pl, partial).map((p) => p.num);
  check('a placement without a number gets one after the highest, not a duplicate', new Set(nums9).size === 9 && Math.max(...nums9) === 9, nums9.join());
  // copies without names: every key row has the Item cell the header promises
  const pl2 = [...pl, { ...pl[0], n: 99, copy: 1, x: 200, y: 200 }];
  const keyHTML = guideHTML({ W: 220, H: 220, units: 'mm', paper: 'a4', placements: pl2, items: Object.fromEntries(Object.entries(info).map(([k, v]) => [k, { ...v, name: '' }])), unused: [], bgHex: '#fff',
    parts: { overview: false, layout: false, inventory: false, coords: false, sheets: false, key: true } });
  const keyTable = keyHTML.slice(keyHTML.indexOf('<table class="key">'), keyHTML.indexOf('</table>'));
  const cells = [...keyTable.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => (m[1].match(/<t[hd][ >]/g) || []).length);
  check('with copies but no names, every key row has as many cells as the header', cells.length === 11 && cells.every((c) => c === cells[0]), `cells per row: ${[...new Set(cells)].join(', ')}`);
  const sheets = (html.match(/class="page fixed sheetpage"/g) || []).length;
  // inventory numbers: reading order, rows top to bottom, each left to right, photo after photo
  const box = (id, x, y, photoId = 'a') => ({ id, photoId, x0: x, y0: y, w: 20, h: 20, excluded: false });
  const scattered = [box('r2b', 300, 104), box('r1b', 200, 8), box('r1a', 10, 0), box('r2a', 40, 96), box('r1c', 400, -2), box('p2', 0, 0, 'b'), { ...box('x', 5, 50), excluded: true }];
  const nums = inventoryNumbers(scattered, ['a', 'b']);
  check('inventory numbers run in reading order (rows, then left to right), then on to the next photo; excluded items get none',
    ['r1a', 'r1b', 'r1c', 'r2a', 'r2b', 'p2'].map((id) => nums.get(id)).join() === '1,2,3,4,5,6' && !nums.has('x'),
    ['r1a', 'r1b', 'r1c', 'r2a', 'r2b', 'p2'].map((id) => `${id}=${nums.get(id)}`).join(' '));
  const placedOnly = inventoryNumbers(scattered, ['a', 'b'], new Set(['r1c', 'r2a', 'p2']));
  check('with unused items left out, only the placed ones are numbered, still in reading order',
    ['r1c', 'r2a', 'p2'].map((id) => placedOnly.get(id)).join() === '1,2,3' && placedOnly.size === 3, [...placedOnly].map(([k, v]) => `${k}=${v}`).join(' '));

  // the one-page layout and the numbered inventory: one number per object everywhere, unused ones dashed
  const numbers = Object.fromEntries(items.slice(0, 12).map((it, i) => [it.id, 12 - i]));
  const inv = {
    photos: [{ name: 'p', url: 'data:image/jpeg;base64,', W: 300, H: 200 }],
    items: items.slice(0, 12).map((it, i) => ({ id: it.id, num: numbers[it.id], name: it.name, photo: 0, x: 20 + 20 * i, y: 50, outline: itemOutline(it) })),
  };
  const h2 = guideHTML({ W: 220, H: 220, units: 'mm', paper: 'a4', placements: pl, items: info, unused: [], bgHex: '#ffffff', inventory: inv, numbers,
    parts: { overview: false, key: false, coords: false, sheets: false, layout: true, inventory: true } });
  const invPage = h2.slice(h2.indexOf('invpage'));
  const labelled = [...invPage.matchAll(/class="ilab"[^>]*>(\d+)</g)].map((m) => m[1]).sort((a, b) => a - b).join();
  const onLayout = [...h2.slice(0, h2.indexOf('invpage')).matchAll(/<text [^>]*>(\d+)</g)].map((m) => m[1]).sort((a, b) => a - b).join();
  check('the inventory page labels every object with its inventory number, and dashes the 3 unused',
    labelled === '4,5,6,7,8,9,10,11,12' && (invPage.match(/class="ilab spare"/g) || []).length === 3 && (invPage.match(/class="iol spare"/g) || []).length === 3, `labels ${labelled}`);
  check('the layout labels the same objects with the same numbers', onLayout === '4,5,6,7,8,9,10,11,12', `labels ${onLayout}`);
  const onePage = h2.slice(h2.indexOf('the layout on one page'), h2.indexOf('invpage'));
  check('the one-page layout numbers every placed item once', (onePage.match(/<g class="lab">/g) || []).length === 9 && /scaled to \d+%/.test(onePage));
  check('the guide has one 1:1 sheet per page window, each with a 100 mm test bar', sheets === pageWindows(220, 220, ...Object.values(sheetRoom(PAPERS.a4))).windows.length && (html.match(/class="ruler"/g) || []).length === sheets,
    `${sheets} sheets`);
}
