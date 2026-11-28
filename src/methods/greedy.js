// Greedy constructive: place the items one at a time, each where it lowers the
// score most, and never revisit a placement. The baseline every other solver
// is measured against, and the starting layout for annealing.
//
//   largest first  items in order of area, largest first: big items claim
//                  their best spots before the small ones fill the gaps.
//   best next      at each step, a handful of unused items each try a few
//                  positions and the one that helps most is placed: items go
//                  where they help most, at a few times the cost.
//
// An item that nothing lowers the score for stays unused (an item can only
// hurt a picture it matches nowhere).

import { bestPlacement } from './common.js';

export const greedy = {
  id: 'greedy',
  label: 'Greedy',
  start(P, rand, params = {}) {
    const order = params.order === 'bestNext' ? 'bestNext' : 'largest';
    const tries = params.tries || 60;
    const queue = P.inst.map((s, n) => n).filter((n) => !P.poses[n])
      .sort((a, b) => P.prep[P.inst[b].i].item.areaMm2 - P.prep[P.inst[a].i].item.areaMm2 || a - b);
    const total = queue.length;
    let done = 0;
    // best next: items that found nothing to improve since the last placement
    // (the layout has not changed since, so they are unlikely to now; any placement resets it)
    const failed = new Set();
    return {
      label: order === 'bestNext' ? 'Best-next greedy' : 'Greedy',
      progress: () => (total ? done / total : 1),
      next() {
        if (!queue.length) return false;
        if (order === 'largest') {
          const n = queue.shift();
          done++;
          const r = bestPlacement(P, n, tries, rand);
          if (r) P.set(n, r.pose);
          return queue.length > 0;
        }
        // best next: a few candidates (distinct items first), each with fewer tries
        const seenItems = new Set(), pool = [];
        for (const n of queue) {
          if (seenItems.has(P.inst[n].i) || failed.has(P.inst[n].i)) continue;
          seenItems.add(P.inst[n].i);
          pool.push(n);
        }
        const picks = [];
        while (picks.length < Math.min(8, pool.length)) {
          const j = Math.floor(rand() * pool.length);
          picks.push(pool.splice(j, 1)[0]);
        }
        let best = null;
        for (const n of picks) {
          const r = bestPlacement(P, n, Math.max(12, tries >> 2), rand);
          if (r && (!best || r.d < best.d)) best = { n, ...r };
        }
        if (!best) {
          // none of these helps; give the rest a turn, and stop only when every item has had one
          for (const n of picks) failed.add(P.inst[n].i);
          if (pool.length) return true;
          done = total; queue.length = 0;
          return false;
        }
        failed.clear();
        P.set(best.n, best.pose);
        queue.splice(queue.indexOf(best.n), 1);
        done++;
        return queue.length > 0;
      },
    };
  },
};
