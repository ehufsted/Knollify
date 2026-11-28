// The problem every solver works on, and the moves they make.
//
// A PROBLEM is built from the items, the prepared target, the canvas and the
// settings: the scorer (core/score.js), the occupancy grid (core/collide.js),
// one INSTANCE per physical object (an item with quantity 3 is three
// instances), and each instance's pose, or null while it is unused.
//
// A pose is {k, ax, ay}: turn k (core/poses.js) and the anchor on the
// collision grid, centre (ax·CELL, ay·CELL) mm. Every change goes through
// `tryMove`, which tests the occupancy grid and evaluates the score change
// without changing anything, and `apply`, which commits it, so a solver is only
// a policy for proposing moves. Collision is a hard constraint throughout:
// every layout a solver ever holds is legal, so Stop always keeps a buildable
// one.
//
// Per (item, turn) the footprint and the stamps are built on first use and
// cached; copies of an item share them.
//
// LOCKED instances (P.locked, set by the person in the Layout view) keep their
// pose: solvers neither move nor remove them, and work around them.

import { createScorer, viewModel, matchWeights, itemLevel } from './core/score.js';
import { createOccupancy, itemField, footprint, CELL } from './core/collide.js';
import { angleStep, turns, poseDeg } from './core/poses.js';
import { LINEAR_LUT, hexToLinear, rgbToOKLab } from './core/color.js';

/**
 * @param {object} input
 *   items: item objects (core/items.js) that may be used (excluded ones already dropped)
 *   target: {w, h, lin}  linear RGB, ALREADY at viewModel's working size
 *   canvas: {W, H, bgHex, viewM}
 *   constraints: {rotation, snapDeg, gapMm, overhangPct}
 *   objective: {matching, blend}
 */
export function buildProblem(input) {
  const { items, target, canvas, constraints, objective } = input;
  const vm = viewModel(canvas.W, canvas.H, canvas.viewM);
  if (target.w !== vm.w || target.h !== vm.h) throw new Error(`target is ${target.w}×${target.h}, the working size is ${vm.w}×${vm.h}`);
  const bgLin = hexToLinear(canvas.bgHex);
  const { wL, wC } = matchWeights(objective.matching, objective.blend);
  const scorer = createScorer({
    target, mmPerPx: vm.mmPerPx, bgLin,
    sigmaCpx: vm.sigmaCmm / vm.mmPerPx, sigmaFpx: vm.sigmaFmm / vm.mmPerPx, wL, wC,
  });
  const overhang = Math.max(0, Math.min(0.9, (constraints.overhangPct || 0) / 100));
  const occ = createOccupancy(canvas.W, canvas.H, overhang);
  const step = angleStep(constraints);
  const nTurns = turns(step);
  const gap = Math.max(0, constraints.gapMm || 0);

  const prep = items.map((item) => ({
    item,
    field: null, level: null,
    fps: new Map(), stamps: new Map(), covers: new Map(),
    lab: rgbToOKLab(...item.meanLin),
  }));
  const inst = [];
  items.forEach((item, i) => { for (let c = 0; c < Math.max(1, item.qty | 0); c++) inst.push({ i, copy: c }); });

  const P = {
    vm, scorer, occ, step, nTurns, gap, canvas, prep, inst, overhang,
    poses: inst.map(() => null),
    locked: new Set(),
    W: canvas.W, H: canvas.H,
    // working-resolution claim counts: how many instances' footprints cover each working pixel (for sampling free space)
    claim: new Uint16Array(vm.w * vm.h),
    evals: 0,
  };

  P.fp = (i, k) => {
    const pr = prep[i];
    let f = pr.fps.get(k);
    if (!f) {
      if (!pr.field) pr.field = itemField(pr.item, gap);
      f = footprint(pr.item, pr.field, k, step);
      pr.fps.set(k, f);
    }
    return f;
  };
  P.stamp = (i, k) => {
    const pr = prep[i];
    let s = pr.stamps.get(k);
    if (!s) {
      if (!pr.level) pr.level = itemLevel(pr.item, 1 / vm.mmPerPx, LINEAR_LUT);
      s = scorer.makeStamp(pr.item, pr.level, k, step);
      pr.stamps.set(k, s);
    }
    return s;
  };
  /**
   * Working pixels a footprint touches, relative to the item's centre in
   * working px: flat [u, v, u, v, ...] (approximate: only for steering where
   * solvers sample new positions, never for legality).
   */
  P.cover = (i, k) => {
    const pr = prep[i];
    let c = pr.covers.get(k);
    if (!c) {
      const f = P.fp(i, k), seen = new Set(), out = [];
      const m = vm.mmPerPx;
      for (let t = 0; t < f.runs.length; t += 3) {
        const v = Math.floor(((f.runs[t] + 0.5) * CELL) / m);
        for (let x = f.runs[t + 1]; x <= f.runs[t + 2]; x++) {
          const u = Math.floor(((x + 0.5) * CELL) / m);
          const key = `${u},${v}`;
          if (!seen.has(key)) { seen.add(key); out.push(u, v); }
        }
      }
      c = Int32Array.from(out);
      pr.covers.set(k, c);
    }
    return c;
  };

  P.px = (ax) => Math.round((ax * CELL) / vm.mmPerPx);
  P.change = (n, pose, sign) => ({ st: P.stamp(inst[n].i, pose.k), px: P.px(pose.ax), py: P.px(pose.ay), sign });

  function claim(n, pose, d) {
    const c = P.cover(inst[n].i, pose.k);
    const px = P.px(pose.ax), py = P.px(pose.ay);
    for (let t = 0; t < c.length; t += 2) {
      const x = px + c[t], y = py + c[t + 1];
      if (x >= 0 && y >= 0 && x < vm.w && y < vm.h) P.claim[y * vm.w + x] += d;
    }
  }

  /** Set (or clear, with pose null) instance n's pose; commits score and occupancy. */
  P.set = (n, pose) => {
    const old = P.poses[n];
    const changes = [];
    if (old) {
      occ.remove(P.fp(inst[n].i, old.k), old.ax, old.ay, n);
      claim(n, old, -1);
      changes.push(P.change(n, old, -1));
    }
    if (pose) {
      occ.place(P.fp(inst[n].i, pose.k), pose.ax, pose.ay, n);
      claim(n, pose, 1);
      changes.push(P.change(n, pose, 1));
    }
    P.poses[n] = pose;
    if (changes.length) scorer.commit(changes);
  };

  /** Is pose legal for instance n, ignoring n's own current cells (and those of `also`)? */
  P.legal = (n, pose, also = -1) => {
    const f = P.fp(inst[n].i, pose.k);
    if (also < 0) return occ.test(f, pose.ax, pose.ay, n);
    // a pair move: temporarily lift `also`
    const op = P.poses[also];
    if (op) occ.remove(P.fp(inst[also].i, op.k), op.ax, op.ay, also);
    const ok = occ.test(f, pose.ax, pose.ay, n);
    if (op) occ.place(P.fp(inst[also].i, op.k), op.ax, op.ay, also);
    return ok;
  };

  /**
   * Are several moves legal together: [[n, newPose|null], ...]? The moving
   * instances are lifted, the new poses tested and placed one by one (so they
   * must clear each other too), then everything is put back.
   */
  P.legalSet = (moves) => {
    const lifted = [];
    for (const [n] of moves) {
      const op = P.poses[n];
      if (op) { occ.remove(P.fp(inst[n].i, op.k), op.ax, op.ay, n); lifted.push(n); }
    }
    const placed = [];
    let ok = true;
    for (const [n, pose] of moves) {
      if (!pose) continue;
      const f = P.fp(inst[n].i, pose.k);
      if (!occ.test(f, pose.ax, pose.ay, -1)) { ok = false; break; }
      occ.place(f, pose.ax, pose.ay, n);
      placed.push([n, pose]);
    }
    for (const [n, pose] of placed) occ.remove(P.fp(inst[n].i, pose.k), pose.ax, pose.ay, n);
    for (const n of lifted) { const op = P.poses[n]; occ.place(P.fp(inst[n].i, op.k), op.ax, op.ay, n); }
    return ok;
  };

  /** Commit several moves together (lift all, then place all). */
  P.applySet = (moves) => {
    for (const [n] of moves) if (P.poses[n]) P.set(n, null);
    for (const [n, pose] of moves) if (pose) P.set(n, pose);
  };

  /** ΔJ of moving several instances at once: [[n, newPose|null], ...] (no legality check). */
  P.delta = (moves) => {
    const changes = [];
    for (const [n, pose] of moves) {
      const old = P.poses[n];
      if (old) changes.push(P.change(n, old, -1));
      if (pose) changes.push(P.change(n, pose, 1));
    }
    P.evals++;
    return changes.length ? scorer.evaluate(changes) : 0;
  };

  /** Rebuild score and occupancy from scratch for the given poses (restoring a best, or after load). */
  P.rebuild = (poses) => {
    scorer.reset();
    occ.clear();
    P.claim.fill(0);
    P.poses = inst.map(() => null);
    poses.forEach((pose, n) => { if (pose) P.set(n, pose); });
  };

  /** Instance n's turn in degrees (as placed, or at turn k). */
  P.degOf = (n, k) => poseDeg(prep[inst[n].i].item, k, step);
  P.layoutDeg = (n) => P.degOf(n, P.poses[n].k);

  /** A pose's anchor from a canvas point in mm. */
  P.anchor = (x, y, k) => ({ k, ax: Math.round(x / CELL), ay: Math.round(y / CELL) });

  /** The layout as plain placements, mm and degrees. */
  P.layout = () => {
    const out = [];
    P.poses.forEach((pose, n) => {
      if (!pose) return;
      const it = prep[inst[n].i].item;
      out.push({ n, item: inst[n].i, id: it.id, copy: inst[n].copy, k: pose.k, x: pose.ax * CELL, y: pose.ay * CELL, rotDeg: poseDeg(it, pose.k, step), locked: P.locked.has(n) });
    });
    return out;
  };

  return P;
}

/**
 * Load placements (from a previous run or a project) into a fresh problem:
 * each is matched to an unused instance of its item (by id) and kept only if it
 * is legal where it is; the rest are reported. Locked ones go first, so the
 * others give way to them, and stay locked.
 */
export function loadPlacements(P, placements) {
  const dropped = [];
  const taken = new Set();
  const ordered = [...placements.filter((p) => p.locked), ...placements.filter((p) => !p.locked)];
  for (const pl of ordered) {
    const free = (s, j) => !taken.has(j) && P.prep[s.i].item.id === pl.id;
    let n = P.inst.findIndex((s, j) => free(s, j) && s.copy === (pl.copy || 0));
    if (n < 0) n = P.inst.findIndex(free);
    if (n < 0) { dropped.push(pl); continue; }
    // the turn from the saved angle, so a layout survives a change of rotation step (to the nearest allowed turn)
    const axisDeg = (P.prep[P.inst[n].i].item.axis * 180) / Math.PI;
    const k = ((Math.round((pl.rotDeg + axisDeg) / P.step) % P.nTurns) + P.nTurns) % P.nTurns;
    const pose = P.anchor(pl.x, pl.y, k);
    if (!P.legal(n, pose)) { dropped.push(pl); continue; }
    taken.add(n);
    P.set(n, pose);
    if (pl.locked) P.locked.add(n);
  }
  return dropped;
}
