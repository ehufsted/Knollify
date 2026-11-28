// A solve run: build the problem, then run the pipeline's stages in slices,
// so the worker can report progress and listen for Stop between them. DOM-free
// and worker-free: the harness drives it directly with no time limit.
//
// DETERMINISM. Every stage draws from one seeded stream, and a slice boundary
// only decides when control returns, never what is computed, so the same input
// and seed give the same layout however the run is sliced.

import { buildProblem, loadPlacements } from './engine.js';
import { SOLVERS } from './methods/index.js';
import { viewModel } from './core/score.js';
import { LINEAR_LUT, toEncoded, oklabToRgb } from './core/color.js';
import { mulberry32 } from './shim/random.js';

/** The target (encoded RGBA, already cropped to the canvas) area-averaged to w × h in linear light. */
export function targetToLinear(rgba, w, h) {
  const { width: sw, height: sh, data } = rgba;
  const lin = new Float32Array(3 * w * h);
  const sx = sw / w, sy = sh / h;
  for (let y = 0; y < h; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < w; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      let r = 0, g = 0, b = 0, ws = 0;
      for (let iy = Math.floor(y0); iy < Math.min(sh, Math.ceil(y1)); iy++) {
        const wy = Math.min(iy + 1, y1) - Math.max(iy, y0);
        if (wy <= 0) continue;
        for (let ix = Math.floor(x0); ix < Math.min(sw, Math.ceil(x1)); ix++) {
          const wgt = wy * (Math.min(ix + 1, x1) - Math.max(ix, x0));
          if (wgt <= 0) continue;
          const q = 4 * (iy * sw + ix);
          r += wgt * LINEAR_LUT[data[q]]; g += wgt * LINEAR_LUT[data[q + 1]]; b += wgt * LINEAR_LUT[data[q + 2]];
          ws += wgt;
        }
      }
      const o = 3 * (y * w + x);
      lin[o] = r / ws; lin[o + 1] = g / ws; lin[o + 2] = b / ws;
    }
  }
  return { w, h, lin };
}

/**
 * @param {object} input  items, targetRGBA, canvas, constraints, objective (see engine.js)
 * @param {Array<[string, object]>} stages  [[solver id, params], ...]
 * @param {number} seed
 * @param {object[]|null} start  placements to begin from (Refine), or null
 */
export function createRun(input, stages, seed, start = null) {
  const vm = viewModel(input.canvas.W, input.canvas.H, input.canvas.viewM);
  const target = targetToLinear(input.targetRGBA, vm.w, vm.h);
  const P = buildProblem({ ...input, target });
  const rand = mulberry32(seed >>> 0);
  const dropped = start ? loadPlacements(P, start) : [];
  let si = 0, cur = null, reports = {};
  const t0 = Date.now();

  function stageInfo() {
    return { stage: si, stages: stages.length, label: cur ? cur.label : 'Done', progress: cur ? cur.progress() : 1 };
  }

  return {
    P, dropped,
    /**
     * Run for up to `ms` (Infinity = to the end), or up to `units` calls of a
     * stage's next() (the harness slices by work, since its clock is virtual).
     * Returns true while work remains.
     */
    step(ms = Infinity, units = Infinity) {
      const until = Date.now() + ms;
      let left = units;
      while (si < stages.length) {
        if (!cur) {
          const [id, params] = stages[si];
          cur = SOLVERS[id].start(P, rand, params);
        }
        let more = true;
        while (more) {
          more = cur.next();
          if (more && (Date.now() >= until || --left <= 0)) return true;
        }
        if (cur.report) reports[stages[si][0]] = cur.report();
        cur = null;
        si++;
        if (Date.now() >= until && si < stages.length) return true;
      }
      return false;
    },
    /** Stop now, keeping the best layout the current stage has seen. */
    stop() {
      if (cur && cur.finish) cur.finish();
      cur = null;
      si = stages.length;
    },
    info: stageInfo,
    snapshot() {
      const layout = P.layout();
      const area = layout.reduce((s, pl) => s + P.prep[pl.item].item.areaMm2, 0);
      return {
        placements: layout,
        J: P.scorer.J(), rmsDE: P.scorer.rmsDE(),
        used: layout.length, total: P.inst.length,
        coverage: area / (P.W * P.H),
        evals: P.evals, elapsed: Date.now() - t0,
        ...stageInfo(),
      };
    },
    extras: () => extrasOf(P, reports),
  };
}

/** What a finished run sends back besides the layout: the coarse views and the error map. Also used after hand edits. */
export function extrasOf(P, reports = {}) {
  const { w, h } = P.vm;
  const toRGBA = (lin) => {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      for (let c = 0; c < 3; c++) out[4 * p + c] = Math.round(255 * toEncoded(lin[3 * p + c]));
      out[4 * p + 3] = 255;
    }
    return out;
  };
  // the coarse target back to linear from its OKLab (the scorer keeps it that way)
  const TL = P.scorer.targetLab[0], tl = new Float32Array(3 * w * h);
  for (let p = 0; p < w * h; p++) tl.set(oklabToRgb([TL[3 * p], TL[3 * p + 1], TL[3 * p + 2]]), 3 * p);
  return {
    w, h, mmPerPx: P.vm.mmPerPx, sigmaCmm: P.vm.sigmaCmm,
    render: toRGBA(P.scorer.blurred[0]),
    target: toRGBA(tl),
    err: P.scorer.errMap(),
    reports,
  };
}
