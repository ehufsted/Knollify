// What the solvers share: where to try an item, and polishing one pose.
//
// WHERE TO TRY. Uniform random positions waste almost every try once the
// canvas fills up. Instead positions are drawn in proportion to how much the
// item's mean color would help there: the current coarse error at a pixel
// minus the error the item's mean color would leave, clipped at zero, and only
// over working pixels no placed item claims. Where nothing would help (or the
// item matches nowhere) it falls back to free pixels uniformly.

import { CELL } from '../core/collide.js';

/** Up to `count` canvas points (mm) to try item i at. */
export function samplePositions(P, i, count, rand) {
  const { w, h, mmPerPx } = P.vm;
  const lab = P.prep[i].lab;
  const n = w * h;
  const cum = new Float64Array(n);
  let s = 0, free = 0;
  for (let p = 0; p < n; p++) {
    if (!P.claim[p]) {
      free++;
      const g = P.scorer.errAt(p) - P.scorer.errAgainst(p, lab);
      if (g > 0) s += g;
    }
    cum[p] = s;
  }
  if (!free) return [];
  const out = [];
  if (s > 0) {
    for (let t = 0; t < count; t++) {
      const r = rand() * s;
      let lo = 0, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
      out.push([((lo % w) + rand()) * mmPerPx, (Math.floor(lo / w) + rand()) * mmPerPx]);
    }
  } else {
    for (let t = 0; t < count * 4 && out.length < count; t++) {
      const p = Math.floor(rand() * n);
      if (!P.claim[p]) out.push([((p % w) + rand()) * mmPerPx, (Math.floor(p / w) + rand()) * mmPerPx]);
    }
  }
  return out;
}

/** The turns to try at each position: all of them for knolled, else a few at random. */
export function turnsToTry(P, rand, few = 4) {
  if (P.nTurns <= 4) return [...Array(P.nTurns).keys()];
  const ks = new Set();
  while (ks.size < few) ks.add(Math.floor(rand() * P.nTurns));
  return [...ks];
}

/**
 * Hill-climb one instance's (proposed, not yet committed) pose: shifts of 8,
 * 4, 2, 1 cells in the four directions and neighbouring turns, keeping any
 * legal improvement, until none helps or the budget runs out.
 * @returns {{pose, d}} the best pose and its ΔJ against the current layout
 */
export function polish(P, n, pose, d, budget = 48) {
  const turnSteps = P.nTurns <= 4 ? [1, 2, 3] : [1, -1, 3, -3];
  let evals = 0;
  for (const st of [8, 4, 2, 1]) {
    let improved = true;
    while (improved && evals < budget) {
      improved = false;
      const tries = [[st, 0], [-st, 0], [0, st], [0, -st]].map(([dx, dy]) => ({ k: pose.k, ax: pose.ax + dx, ay: pose.ay + dy }));
      if (st === 1) for (const t of turnSteps) tries.push({ k: (((pose.k + t) % P.nTurns) + P.nTurns) % P.nTurns, ax: pose.ax, ay: pose.ay });
      for (const q of tries) {
        if (evals >= budget) break;
        evals++;
        const dq = P.delta([[n, q]]);
        if (dq < d - 1e-12 && P.legal(n, q)) { pose = q; d = dq; improved = true; }
      }
    }
  }
  return { pose, d };
}

/**
 * The best legal pose found for an unused instance n from `count` sampled
 * positions × turns, polished; null when nothing found lowers J.
 */
export function bestPlacement(P, n, count, rand) {
  const i = P.inst[n].i;
  const pts = samplePositions(P, i, count, rand);
  const ks = turnsToTry(P, rand);
  const cands = [];
  for (const [x, y] of pts) {
    for (const k of ks) {
      const pose = { k, ax: Math.round(x / CELL), ay: Math.round(y / CELL) };
      const d = P.delta([[n, pose]]);
      if (d < 0) cands.push({ d, pose });
    }
  }
  cands.sort((a, b) => a.d - b.d);
  for (const c of cands) {
    if (P.legal(n, c.pose)) {
      const r = polish(P, n, c.pose, c.d);
      return r.d < 0 ? r : null;
    }
  }
  return null;
}
