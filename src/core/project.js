// A project file (.knoll.json): everything needed to pick the work up again.
//
//   { app: 'Knollify', version, savedAt, name, units,
//     photos: [{ id, name, src, calib, seg, wb }],
//     items:  [{ id, photoId, name, qty, excluded, x0, y0, w, h, mask }],
//     target: { src, crop, adjust, fit },
//     canvas: { widthMm, heightMm, bgHex, viewM },
//     settings: { rotation, snapDeg, gapMm, overhangPct, matching, blend, pipeline, effort, seed, guideUnused },
//     layout: { placements: [{ id, copy, x, y, rotDeg, locked }], rmsDE, coverage, seed, pipeline } | null }
//
// src is { kind: 'file', name, dataURL } (the ORIGINAL file's bytes, never
// re-encoded pixels, so reopening rectifies exactly the same photo) or
// { kind: 'sample', name, seed } for a generated sample.
//
// ITEMS ARE STORED AS MASKS, not pixels: a mask (run-length, core/raster.js)
// and where it sits in the photo after rectification. Their pixels are cut
// again from the photo on load, so every manual fix (merges, splits, names,
// quantities) survives while the file holds each photo only once. Their
// measurements are recomputed.
//
// Loading is untrusted input: every field is checked, anything unusable is
// replaced by its default with a reason, and only a file that is not a
// project at all, or is from a newer version, is refused outright.

import { normalizeHex } from './color.js';
import { SEG_DEFAULTS } from './segment.js';
import { ADJUST_DEFAULTS, CROP_DEFAULT } from './target.js';
import { FIT_DEFAULT } from './fit.js';

export const PROJECT_VERSION = 1;
export const APP = 'Knollify';
export const EXT = '.knoll.json';

export const CANVAS_DEFAULTS = { widthMm: 600, heightMm: 400, bgHex: '#efece4', viewM: 2 };
export const SETTINGS_DEFAULTS = {
  rotation: 'knolled', snapDeg: 15, gapMm: 2, overhangPct: 0,
  matching: 'color', blend: 0.5, pipeline: 'greedyAnneal', effort: 'normal', seed: 1,
  guideUnused: false,  // the guide shows (and numbers) the items a layout does not use
};
export const CALIB_DEFAULT = () => ({ method: 'scale', corners: null, sizeMm: { w: 500, h: 350 }, scale: { kind: 'width', dpi: 300, widthMm: 600 } });
export const WB_DEFAULT = () => ({ mode: 'off', hex: '#808080' });

/** The project as JSON text. */
export function projectJSON(p) {
  return JSON.stringify({ app: APP, version: PROJECT_VERSION, savedAt: new Date().toISOString(), ...p });
}

/**
 * @param {string|object} json
 * @returns {{project: object, problems: string[]}}
 */
export function parseProject(json) {
  let o = json;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch (e) { throw new Error(`not a Knollify project (not JSON: ${e.message})`); }
  }
  if (!o || typeof o !== 'object' || o.app !== APP) throw new Error('not a Knollify project');
  if (!(o.version >= 1)) throw new Error('not a Knollify project (no version)');
  if (o.version > PROJECT_VERSION) throw new Error(`made by a newer version of Knollify (project version ${o.version}, this app reads up to ${PROJECT_VERSION})`);
  const problems = [];
  const num = (v, def, label, ok = (x) => x >= 0) => {
    const x = Number(v);
    if (v === undefined || v === null || !isFinite(x) || !ok(x)) { if (v !== undefined) problems.push(`${label}: unusable, using ${def}`); return def; }
    return x;
  };
  const str = (v, def) => (typeof v === 'string' ? v : def);

  const photos = [];
  for (const [i, p] of (Array.isArray(o.photos) ? o.photos : []).entries()) {
    const src = parseSrc(p && p.src);
    if (!src || typeof p.id !== 'string') { problems.push(`photo ${i + 1}: unusable, left out (with its items)`); continue; }
    const c = p.calib || {}, d = CALIB_DEFAULT();
    const corners = Array.isArray(c.corners) && c.corners.length === 4 && c.corners.every((q) => Array.isArray(q) && q.length === 2 && q.every(isFinite)) ? c.corners.map((q) => q.map(Number)) : null;
    const calib = {
      method: ['markers', 'corners', 'scale'].includes(c.method) ? c.method : 'scale',
      corners,
      sizeMm: { w: num((c.sizeMm || {}).w, d.sizeMm.w, 'calibration width', (x) => x > 0), h: num((c.sizeMm || {}).h, d.sizeMm.h, 'calibration height', (x) => x > 0) },
      scale: {
        kind: (c.scale || {}).kind === 'dpi' ? 'dpi' : 'width',
        dpi: num((c.scale || {}).dpi, d.scale.dpi, 'DPI', (x) => x > 0),
        widthMm: num((c.scale || {}).widthMm, d.scale.widthMm, 'photo width', (x) => x > 0),
      },
    };
    if (calib.method !== 'scale' && !corners) { problems.push(`photo ${i + 1}: corners missing, so it is scaled by width instead`); calib.method = 'scale'; }
    const s = p.seg || {};
    const seg = {
      bgHex: s.bgHex ? normalizeHex(s.bgHex) : null,
      tol: num(s.tol, SEG_DEFAULTS.tol, 'tolerance', (x) => x > 0),
      shadow: num(s.shadow, SEG_DEFAULTS.shadow, 'shadow', (x) => x >= 0 && x <= 0.9),
      cleanMm: num(s.cleanMm, SEG_DEFAULTS.cleanMm, 'clean-up'),
      minAreaMm2: num(s.minAreaMm2, SEG_DEFAULTS.minAreaMm2, 'smallest item'),
    };
    const wb = { mode: ['off', 'neutral', 'color'].includes((p.wb || {}).mode) ? p.wb.mode : 'off', hex: normalizeHex((p.wb || {}).hex) || '#808080' };
    photos.push({ id: p.id, name: str(p.name, `photo ${i + 1}`), src, calib, seg, wb });
  }

  const photoIds = new Set(photos.map((p) => p.id));
  const items = [];
  const ids = new Set();
  for (const [i, t] of (Array.isArray(o.items) ? o.items : []).entries()) {
    const ok = t && typeof t.id === 'string' && !ids.has(t.id) && photoIds.has(t.photoId) &&
      [t.x0, t.y0].every((v) => Number.isInteger(v) && v >= 0) && [t.w, t.h].every((v) => Number.isInteger(v) && v > 0) && typeof t.mask === 'string';
    if (!ok) { problems.push(`item ${i + 1}: unusable, left out`); continue; }
    ids.add(t.id);
    items.push({
      id: t.id, photoId: t.photoId, name: str(t.name, `item ${i + 1}`),
      qty: Number.isInteger(t.qty) && t.qty >= 1 && t.qty <= 99 ? t.qty : 1,
      excluded: t.excluded === true, x0: t.x0, y0: t.y0, w: t.w, h: t.h, mask: t.mask,
    });
  }

  const tg = o.target || {};
  const cr = tg.crop || {};
  const ad = tg.adjust || {};
  const target = {
    src: tg.src ? parseSrc(tg.src) : null,
    crop: {
      cx: num(cr.cx, CROP_DEFAULT.cx, 'crop', (x) => x >= 0 && x <= 1),
      cy: num(cr.cy, CROP_DEFAULT.cy, 'crop', (x) => x >= 0 && x <= 1),
      zoom: num(cr.zoom, CROP_DEFAULT.zoom, 'crop zoom', (x) => x >= 1 && x <= 20),
    },
    adjust: {
      brightness: num(ad.brightness, ADJUST_DEFAULTS.brightness, 'brightness', (x) => x > 0),
      contrast: num(ad.contrast, ADJUST_DEFAULTS.contrast, 'contrast', (x) => x >= 0),
      saturation: num(ad.saturation, ADJUST_DEFAULTS.saturation, 'saturation'),
      blurMm: num(ad.blurMm, ADJUST_DEFAULTS.blurMm, 'blur'),
    },
    // absent in projects saved before the fit existed: those open with it off, as they were made
    fit: {
      mode: ['off', 'tone', 'color'].includes((tg.fit || {}).mode) ? tg.fit.mode : tg.fit ? FIT_DEFAULT.mode : 'off',
      strength: num((tg.fit || {}).strength, FIT_DEFAULT.strength, 'fit strength', (x) => x >= 0 && x <= 1),
    },
  };
  if (tg.src && !target.src) problems.push('target image: unusable, none loaded');

  const cv = o.canvas || {};
  const canvas = {
    widthMm: num(cv.widthMm, CANVAS_DEFAULTS.widthMm, 'canvas width', (x) => x > 0),
    heightMm: num(cv.heightMm, CANVAS_DEFAULTS.heightMm, 'canvas height', (x) => x > 0),
    bgHex: normalizeHex(cv.bgHex) || CANVAS_DEFAULTS.bgHex,
    viewM: num(cv.viewM, CANVAS_DEFAULTS.viewM, 'viewing distance', (x) => x > 0),
  };

  const st = o.settings || {}, D = SETTINGS_DEFAULTS;
  const settings = {
    rotation: ['knolled', 'snap', 'free'].includes(st.rotation) ? st.rotation : D.rotation,
    snapDeg: num(st.snapDeg, D.snapDeg, 'snap step', (x) => x >= 1 && x <= 180),
    gapMm: num(st.gapMm, D.gapMm, 'gap'),
    overhangPct: num(st.overhangPct, D.overhangPct, 'overhang', (x) => x >= 0 && x <= 90),
    matching: ['tone', 'color', 'blend'].includes(st.matching) ? st.matching : D.matching,
    blend: num(st.blend, D.blend, 'blend', (x) => x >= 0 && x <= 1),
    pipeline: typeof st.pipeline === 'string' ? st.pipeline : D.pipeline,
    effort: typeof st.effort === 'string' ? st.effort : D.effort,
    seed: num(st.seed, D.seed, 'seed', (x) => Number.isInteger(x)),
    guideUnused: typeof st.guideUnused === 'boolean' ? st.guideUnused : D.guideUnused,
  };

  let layout = null;
  if (o.layout && Array.isArray(o.layout.placements)) {
    const pl = o.layout.placements.filter((p) => p && ids.has(p.id) && [p.x, p.y, p.rotDeg].every(isFinite));
    if (pl.length !== o.layout.placements.length) problems.push(`layout: ${o.layout.placements.length - pl.length} placements refer to missing items and were dropped`);
    layout = { placements: pl.map((p) => ({ id: p.id, copy: Number.isInteger(p.copy) ? p.copy : 0, x: +p.x, y: +p.y, rotDeg: +p.rotDeg, locked: p.locked === true })), seed: settings.seed };
  }

  return {
    project: { name: str(o.name, 'Knollify project'), units: o.units === 'in' ? 'in' : 'mm', photos, items, target, canvas, settings, layout },
    problems,
  };
}

function parseSrc(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.kind === 'sample' && typeof s.name === 'string') return { kind: 'sample', name: s.name, seed: Number.isInteger(s.seed) ? s.seed : 1 };
  if (s.kind === 'file' && typeof s.dataURL === 'string' && /^data:image\//.test(s.dataURL)) return { kind: 'file', name: String(s.name || 'image'), dataURL: s.dataURL };
  return null;
}
