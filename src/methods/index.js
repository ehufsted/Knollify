// The solvers, and the pipelines the app offers. A pipeline is just a list of
// solver stages run on one problem in turn, each starting from the layout the
// last one left (so "greedy, then anneal, then legalize" is configuration,
// not code).

import { greedy } from './greedy.js';
import { anneal } from './anneal.js';
import { legalize } from './legalize.js';

export const SOLVERS = { greedy, anneal, legalize };

export const EFFORT = {
  quick: { label: 'Quick (seconds)', moves: 20000, tries: 40 },
  normal: { label: 'Normal (under a minute)', moves: 150000, tries: 80 },
  long: { label: 'Long (a few minutes)', moves: 600000, tries: 120 },
};

export const PIPELINES = {
  greedyAnneal: {
    label: 'Greedy, then anneal',
    blurb: 'Largest items first, each where it helps most; then random moves refine the layout.',
    stages: (e) => [['greedy', { order: 'largest', tries: e.tries }], ['anneal', { moves: e.moves }], ['legalize', {}]],
  },
  bestNextAnneal: {
    label: 'Best-next greedy, then anneal',
    blurb: 'At each step the item that helps most is placed (slower to start); then annealing.',
    stages: (e) => [['greedy', { order: 'bestNext', tries: e.tries }], ['anneal', { moves: e.moves }], ['legalize', {}]],
  },
  greedy: {
    label: 'Greedy only',
    blurb: 'Largest items first, each where it helps most. Fast; the baseline.',
    stages: (e) => [['greedy', { order: 'largest', tries: e.tries }], ['legalize', {}]],
  },
};

/** "Refine": keep the current layout, anneal it, then fill any gaps with unused items. */
export const refineStages = (e) => [['anneal', { moves: e.moves }], ['greedy', { order: 'largest', tries: e.tries }], ['legalize', {}]];
