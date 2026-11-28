// Simulated annealing: improve a layout by random moves, accepting a worse one
// with probability exp(−ΔJ / T) while the temperature T falls, so the search
// can climb out of the dead ends greedy leaves.
//
// MOVES (every one legal, or not proposed):
//   shift    one placed item by a random offset that shrinks over the run
//            (about 40 mm at the start, 1 mm at the end)
//   turn     one placed item to another allowed turn
//   swap     two placed items trade places (each keeps its turn)
//   replace  a placed item gives its place to an unused one
//   add      an unused item at a position where its color would help
//   remove   a placed item goes back to the tray
//
// Items the person locked are left exactly where they are.
//
// SCHEDULE. T falls geometrically from T0 to T0/1000 over a fixed number of
// moves (not a time budget, so the same seed gives the same layout on any
// machine). T0 is the median worsening of 200 trial moves at the start, so a
// typical bad move is accepted about a third of the time at first.
//
// The best layout seen is kept and restored at the end.

import { CELL } from '../core/collide.js';
import { samplePositions } from './common.js';

const MIX = [['shift', 0.42], ['turn', 0.14], ['swap', 0.14], ['replace', 0.1], ['add', 0.12], ['remove', 0.08]];

export const anneal = {
  id: 'anneal',
  label: 'Annealing',
  start(P, rand, params = {}) {
    const iters = Math.max(100, params.moves || 20000);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    // locked instances are never moved, turned, swapped, replaced or removed
    const placed = () => { const a = []; P.poses.forEach((p, n) => { if (p && !P.locked.has(n)) a.push(n); }); return a; };
    const unused = () => { const a = []; P.poses.forEach((p, n) => { if (!p) a.push(n); }); return a; };
    const pick = (a) => a[Math.floor(rand() * a.length)];

    function propose(t) {
      const on = placed(), off = unused();
      let r = rand(), type = 'shift';
      for (const [k, wgt] of MIX) { if (r < wgt) { type = k; break; } r -= wgt; }
      if (!on.length) type = 'add';
      if (!off.length && (type === 'replace' || type === 'add')) type = 'shift';
      if (on.length < 2 && type === 'swap') type = 'shift';
      if (type === 'shift') {
        const n = pick(on), p = P.poses[n];
        const s = (40 * Math.pow(1 / 40, t)) / CELL;
        const q = { k: p.k, ax: p.ax + Math.round(gauss() * s), ay: p.ay + Math.round(gauss() * s) };
        if (q.ax === p.ax && q.ay === p.ay) q.ax += rand() < 0.5 ? 1 : -1;
        return { type, moves: [[n, q]] };
      }
      if (type === 'turn') {
        const n = pick(on), p = P.poses[n];
        const dk = P.nTurns <= 4 ? 1 + Math.floor(rand() * (P.nTurns - 1)) : Math.round(gauss() * Math.max(1, P.nTurns / 24)) || 1;
        return { type, moves: [[n, { k: (((p.k + dk) % P.nTurns) + P.nTurns) % P.nTurns, ax: p.ax, ay: p.ay }]] };
      }
      if (type === 'swap') {
        const a = pick(on);
        let b = pick(on);
        for (let g = 0; g < 8 && (b === a || P.inst[b].i === P.inst[a].i); g++) b = pick(on);
        if (b === a || P.inst[b].i === P.inst[a].i) return null;
        const pa = P.poses[a], pb = P.poses[b];
        return { type, moves: [[a, { k: pa.k, ax: pb.ax, ay: pb.ay }], [b, { k: pb.k, ax: pa.ax, ay: pa.ay }]] };
      }
      if (type === 'replace') {
        const a = pick(on), u = pick(off), pa = P.poses[a];
        if (P.inst[u].i === P.inst[a].i) return null;
        return { type, moves: [[a, null], [u, { k: Math.floor(rand() * P.nTurns), ax: pa.ax, ay: pa.ay }]] };
      }
      if (type === 'add') {
        const u = pick(off);
        const pts = samplePositions(P, P.inst[u].i, 1, rand);
        if (!pts.length) return null;
        return { type, moves: [[u, { k: Math.floor(rand() * P.nTurns), ax: Math.round(pts[0][0] / CELL), ay: Math.round(pts[0][1] / CELL) }]] };
      }
      return { type: 'remove', moves: [[pick(on), null]] };
    }

    const legal = (m) => (m.moves.length === 1 ? (!m.moves[0][1] || P.legal(m.moves[0][0], m.moves[0][1])) : P.legalSet(m.moves));

    // T0 from trial moves
    const worse = [];
    for (let i = 0; i < 200; i++) {
      const m = propose(0);
      if (!m || !legal(m)) continue;
      const d = P.delta(m.moves);
      if (d > 0) worse.push(d);
    }
    worse.sort((a, b) => a - b);
    const T0 = worse.length ? worse[worse.length >> 1] : 1e-9;

    let it = 0, accepted = 0;
    let bestJ = P.scorer.J(), best = P.poses.slice();
    return {
      label: 'Annealing',
      progress: () => it / iters,
      stats: () => ({ accepted, T0 }),
      next() {
        // a block of moves per call keeps the per-call overhead small
        const end = Math.min(iters, it + 50);
        for (; it < end; it++) {
          const t = it / iters;
          const m = propose(t);
          if (!m || !legal(m)) continue;
          const d = P.delta(m.moves);
          const T = T0 * Math.pow(1e-3, t);
          if (d < 0 || rand() < Math.exp(-d / T)) {
            P.applySet(m.moves);
            accepted++;
            const J = P.scorer.J();
            if (J < bestJ - 1e-12) { bestJ = J; best = P.poses.slice(); }
          }
        }
        if (it < iters) return true;
        P.scorer.resum();
        if (P.scorer.J() > bestJ + 1e-12) P.rebuild(best);
        return false;
      },
      /** Stopped early: keep the best seen. */
      finish() {
        P.scorer.resum();
        if (P.scorer.J() > bestJ + 1e-12) P.rebuild(best);
      },
    };
  },
};
