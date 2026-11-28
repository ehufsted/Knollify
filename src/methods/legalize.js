// Legalize: the last step of every pipeline, the guarantee that a physical
// layout is buildable.
//
// Every solver here already treats collision as a hard constraint, so for
// their own output this is a check that finds nothing. It earns its place on
// layouts that come from elsewhere (a saved project after the gap or the
// inventory changed): it measures the layout with the independent exact check
// (core/legal.js), takes off any item that is too close to another or past the
// edge, and tries to put each one back at the best legal spot it can find.

import { verifyLayout } from '../core/legal.js';
import { CELL } from '../core/collide.js';
import { bestPlacement } from './common.js';

export const legalize = {
  id: 'legalize',
  label: 'Legalize',
  start(P, rand) {
    let phase = 0, queue = [], report = null;
    return {
      label: 'Checking the layout',
      progress: () => (phase === 0 ? 0 : 0.5),
      report: () => report,
      next() {
        if (phase === 0) {
          phase = 1;
          const list = [];
          P.poses.forEach((pose, n) => { if (pose) list.push(n); });
          const placed = list.map((n) => ({ item: P.prep[P.inst[n].i].item, x: pose(n).ax * CELL, y: pose(n).ay * CELL, k: pose(n).k }));
          const v = verifyLayout(placed, { W: P.W, H: P.H, gapMm: P.gap, step: P.step, overhang: P.overhang });
          const locked = (n) => P.locked.has(n);
          const bad = new Set(v.offCanvas.map((i) => list[i]).filter((n) => !locked(n)));
          // of each clashing pair, take off the smaller item; never a locked one
          for (const [i, j] of v.pairs) {
            const a = list[i], b = list[j];
            if (bad.has(a) || bad.has(b) || (locked(a) && locked(b))) continue;
            if (locked(a) || locked(b)) { bad.add(locked(a) ? b : a); continue; }
            bad.add(P.prep[P.inst[a].i].item.areaMm2 < P.prep[P.inst[b].i].item.areaMm2 ? a : b);
          }
          report = { minGap: v.minGap, clashes: v.pairs.length, offCanvas: v.offCanvas.length, moved: bad.size, lost: 0 };
          queue = [...bad];
          for (const n of queue) P.set(n, null);
          return queue.length > 0;
        }
        const n = queue.shift();
        const r = bestPlacement(P, n, 80, rand);
        if (r) P.set(n, r.pose); else report.lost++;
        return queue.length > 0;
      },
    };
    function pose(n) { return P.poses[n]; }
  },
};
