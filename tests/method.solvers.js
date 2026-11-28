// The solvers: they lower the score, keep every layout legal, and are
// deterministic however the run is sliced.

import { section, check, num, synthItems, baseInput } from './runner.js';
import { createRun } from '../src/solve.js';
import { verifyLayout } from '../src/core/legal.js';
import { PIPELINES, EFFORT, refineStages } from '../src/methods/index.js';

const legalOf = (r) => {
  const P = r.P;
  const pl = r.snapshot().placements.map((p) => ({ item: P.prep[p.item].item, x: p.x, y: p.y, k: p.k }));
  return verifyLayout(pl, { W: P.W, H: P.H, gapMm: P.gap, step: P.step, overhang: P.overhang });
};
const key = (snap) => snap.placements.map((p) => `${p.n}:${p.x},${p.y},${p.k}`).join(';');

export function run() {
  section('method.solvers', 'Greedy lowers the score from the empty canvas; annealing lowers it further; every result passes the exact legality check; the same seed gives the same layout whether the run is sliced finely or not at all.');
  const { items } = synthItems();
  const e = { moves: 4000, tries: 30 };

  const empty = createRun(baseInput(items), [], 1);
  const J0 = empty.P.scorer.J();

  const g = createRun(baseInput(items), PIPELINES.greedy.stages(e), 1);
  g.step();
  const sg = g.snapshot();
  check('greedy lowers the score from the empty canvas', sg.J < J0 * 0.9, `J ${num(J0 * 1e4, 2)} -> ${num(sg.J * 1e4, 2)} (×1e-4); ${sg.used} of ${sg.total} items; RMS ΔE ${num(sg.rmsDE, 2)}; ${sg.evals} evaluations`);
  const vg = legalOf(g);
  check('the greedy layout is legal by the exact check', !vg.pairs.length && !vg.offCanvas.length, `least gap ${num(vg.minGap, 3)} mm`);

  const a = createRun(baseInput(items), PIPELINES.greedyAnneal.stages(e), 1);
  a.step();
  const sa = a.snapshot();
  check('annealing ends below greedy', sa.J < sg.J, `greedy ${num(sg.J * 1e4, 3)}, annealed ${num(sa.J * 1e4, 3)} (×1e-4); ${sa.used} items`);
  const va = legalOf(a);
  check('the annealed layout is legal by the exact check', !va.pairs.length && !va.offCanvas.length, `least gap ${num(va.minGap, 3)} mm`);

  // determinism under slicing: a run stepped a few ms at a time must match the one-shot run
  const b = createRun(baseInput(items), PIPELINES.greedyAnneal.stages(e), 1);
  let slices = 0;
  while (b.step(Infinity, 3)) slices++;
  check('the same seed gives the same layout, sliced or not', key(b.snapshot()) === key(sa) && b.snapshot().J === sa.J, `${slices} slices; J ${num(b.snapshot().J * 1e4, 4)} vs ${num(sa.J * 1e4, 4)}`);
  const c = createRun(baseInput(items), PIPELINES.greedyAnneal.stages(e), 2);
  c.step();
  check('another seed gives another layout', key(c.snapshot()) !== key(sa), `J ${num(c.snapshot().J * 1e4, 3)}`);

  // best-next greedy and free rotation
  const bn = createRun(baseInput(items, { constraints: { rotation: 'free' } }), PIPELINES.bestNextAnneal.stages({ moves: 2000, tries: 30 }), 1);
  bn.step();
  const sb = bn.snapshot(), vb = legalOf(bn);
  check('best-next greedy + annealing, free rotation: lowers the score, legal', sb.J < J0 * 0.9 && !vb.pairs.length && !vb.offCanvas.length,
    `J ${num(sb.J * 1e4, 3)}; ${sb.used} items; least gap ${num(vb.minGap, 3)} mm`);

  // refine from a saved layout under a LARGER gap: legalize must repair it
  const start = sa.placements;
  const rf = createRun(baseInput(items, { constraints: { gapMm: 6 } }), refineStages({ moves: 1000, tries: 30 }), 4, start);
  rf.step();
  const vr = legalOf(rf);
  check('a layout reloaded under a larger gap comes back legal', !vr.pairs.length && !vr.offCanvas.length,
    `${rf.dropped.length} of ${start.length} placements did not fit the 6 mm gap at load; ${rf.snapshot().used} placed after; least gap ${num(vr.minGap, 3)} mm`);

  // locks: Refine (and a fresh Arrange that starts from the locked ones) never moves them
  const locked = sa.placements.slice(0, 4).map((p) => ({ id: p.id, copy: p.copy, x: p.x, y: p.y, rotDeg: p.rotDeg, locked: true }));
  const rest = sa.placements.slice(4).map((p) => ({ id: p.id, copy: p.copy, x: p.x, y: p.y, rotDeg: p.rotDeg }));
  const at = (snap, l) => snap.placements.find((p) => p.id === l.id && p.copy === l.copy);
  const kept = (snap) => locked.every((l) => { const p = at(snap, l); return p && p.locked && p.x === l.x && p.y === l.y && Math.abs(p.rotDeg - l.rotDeg) < 1e-6; });
  const lr = createRun(baseInput(items), refineStages({ moves: 3000, tries: 30 }), 6, [...locked, ...rest]);
  lr.step();
  const lf = createRun(baseInput(items), PIPELINES.greedyAnneal.stages({ moves: 3000, tries: 30 }), 7, locked);
  lf.step();
  const vl = legalOf(lr);
  check('locked items stay exactly where they were, through Refine and through a fresh Arrange', kept(lr.snapshot()) && kept(lf.snapshot()) && !vl.pairs.length,
    `${locked.length} locked; refined layout ${lr.snapshot().used} items, fresh ${lf.snapshot().used} items`);

  // stop keeps a legal layout
  const st = createRun(baseInput(items), PIPELINES.greedyAnneal.stages({ moves: 50000, tries: 30 }), 1);
  st.step(150);
  st.stop();
  const vs = legalOf(st);
  check('stopping mid-run keeps a legal layout', !vs.pairs.length && !vs.offCanvas.length, `${st.snapshot().used} items placed when stopped`);
  void EFFORT;
}
