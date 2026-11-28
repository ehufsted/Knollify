// The collision grid against the independent exact check, and the incremental
// score against a full rebuild.

import { section, check, num, synthItems, baseInput, mkRand } from './runner.js';
import { createRun } from '../src/solve.js';
import { verifyLayout } from '../src/core/legal.js';
import { CELL } from '../src/core/collide.js';

const placedOf = (P) => {
  const list = [];
  P.poses.forEach((p, n) => { if (p) list.push({ item: P.prep[P.inst[n].i].item, x: p.ax * CELL, y: p.ay * CELL, k: p.k }); });
  return list;
};

export function run() {
  section('core.engine', 'Whatever the occupancy grid accepts, the exact check finds at least the gap apart and on the canvas; packed tight, the slack stays inside the bound the grid proof gives (about 2.6 mm at 3 px/mm photos, typically half that). The incremental score equals a rebuild from scratch, and an evaluated move predicts its committed change exactly.');
  const { items } = synthItems();

  for (const [rotation, gapMm] of [['knolled', 2], ['free', 0], ['snap', 3]]) {
    const r = createRun(baseInput(items, { constraints: { rotation, gapMm, snapDeg: 30 } }), [], 1);
    const P = r.P, rand = mkRand(7);
    // throw instances at random legal spots
    let tries = 0;
    for (let n = 0; n < P.inst.length; n++) {
      for (let t = 0; t < 400; t++, tries++) {
        const pose = { k: Math.floor(rand() * P.nTurns), ax: Math.floor(rand() * P.occ.cols), ay: Math.floor(rand() * P.occ.rows) };
        if (P.legal(n, pose)) { P.set(n, pose); break; }
      }
    }
    const pl = placedOf(P);
    const v = verifyLayout(pl, { W: P.W, H: P.H, gapMm, step: P.step, overhang: 0 });
    check(`${rotation}, gap ${gapMm} mm: every accepted pose is legal by the exact check`, v.pairs.length === 0 && v.offCanvas.length === 0,
      `${pl.length} placed; least gap ${num(v.minGap, 3)} mm; ${v.pairs.length} clashes, ${v.offCanvas.length} off canvas`);

    // slack: slide each item toward a neighbour until the grid refuses, measure the gap
    let worst = 0, measured = 0;
    for (let n = 0; n < P.inst.length && measured < 12; n++) {
      const p = P.poses[n];
      if (!p) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let q = p;
        for (let s = 1; s < 800; s++) {
          const t = { k: p.k, ax: p.ax + dx * s, ay: p.ay + dy * s };
          if (!P.legal(n, t)) break;
          q = t;
        }
        // blocked by another item (not the edge)?
        const nx = { k: p.k, ax: q.ax + dx, ay: q.ay + dy };
        const f = P.fp(P.inst[n].i, nx.k);
        let edge = false;
        for (let i = 0; i < f.runs.length; i += 3) {
          const y = nx.ay + f.runs[i];
          if (y < 0 || y >= P.occ.rows || nx.ax + f.runs[i + 1] < 0 || nx.ax + f.runs[i + 2] >= P.occ.cols) { edge = true; break; }
        }
        if (edge || (q.ax === p.ax && q.ay === p.ay)) continue;
        P.set(n, q);
        const v2 = verifyLayout(placedOf(P), { W: P.W, H: P.H, gapMm, step: P.step, overhang: 0 });
        P.set(n, p);
        if (isFinite(v2.minGap)) { measured++; worst = Math.max(worst, v2.minGap - gapMm); }
        break;
      }
    }
    // the bound: a cell diagonal and two item-pixel diagonals (collide.js's thr), one slide step
    // (the slide stops a cell short), and one more pixel diagonal of the exact check's own lower bound
    const pxDiag = Math.SQRT2 / items[0].pxPerMm;
    const bound = CELL * Math.SQRT2 + 3 * pxDiag + CELL;
    check(`${rotation}, gap ${gapMm} mm: pushed together, items stop within the derived slack bound`, measured > 0 && worst <= bound, `worst slack ${num(worst, 3)} mm over ${measured} slides; bound ${num(bound, 2)} mm`);
  }

  // incremental score vs rebuild
  const r = createRun(baseInput(items, { constraints: { rotation: 'free' } }), [], 3);
  const P = r.P, rand = mkRand(11);
  let maxPred = 0;
  for (let t = 0; t < 400; t++) {
    const n = Math.floor(rand() * P.inst.length);
    const pose = rand() < 0.15 ? null : { k: Math.floor(rand() * P.nTurns), ax: Math.floor(rand() * P.occ.cols), ay: Math.floor(rand() * P.occ.rows) };
    if (pose && !P.legal(n, pose)) continue;
    const before = P.scorer.J();
    const d = P.delta([[n, pose]]);
    P.set(n, pose);
    maxPred = Math.max(maxPred, Math.abs(P.scorer.J() - before - d));
  }
  const inc = P.scorer.J();
  const poses = P.poses.slice();
  P.rebuild(poses);
  const full = P.scorer.J();
  check('400 random moves: each evaluated ΔJ equals the committed change', maxPred < 1e-9, `largest mismatch ${maxPred.toExponential(2)}`);
  check('the incremental score equals a rebuild from scratch', Math.abs(inc - full) < 1e-7 * Math.max(1, full), `incremental ${inc.toExponential(6)}, rebuilt ${full.toExponential(6)}`);
}
