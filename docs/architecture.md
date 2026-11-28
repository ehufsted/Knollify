# Knollify architecture

Same layering as Photo2Mosaic and HalftoneCuttable: plain ES modules, no
dependencies, compute in workers, a DOM-free harness.

```
src/shim/random.js        the only randomness (seeded mulberry32)
src/core/                 pure functions, no DOM
  homography, markers,    calibration: perspective, printed corner markers,
  imagemeta               scanner DPI from the file bytes
  segment, raster, items  background-color segmentation -> items (mask, cutout,
                          area, centroid, smallest-rectangle axis), merge, split
  synth                   generated inventory photos with known objects
  target, background      crop + adjustments, fit check, canvas-color suggestion
  poses, collide, legal   rotation modes; the occupancy grid; the exact check
  score                   the objective and its incremental stamps
  project, guide          the .knoll.json file; the printable guide
src/engine.js             a problem: scorer + grid + instances + moves
src/methods/              solvers (greedy, anneal, legalize) and pipelines
src/solve.js              a run: stages in slices, snapshots
src/photo.js              one photo: calibrate, rectify, segment, cut
src/photoWorker.js, solveWorker.js
src/app.js, src/app/      the UI, one module per step plus views and drawing
tests/                    harness sections; verify.html / run-tests.ps1
```

## The objective

The layout and the target are compared as the eye sees them from the viewing
distance: both blurred (σ = distance · tan 0.2°, plus a finer scale at a
quarter of that, weight 0.35), compared per pixel in OKLab (lightness only for
Tone matching). Blurring is done in linear light.

**Why it is fast.** The render is blurred as a difference from the canvas
color, and blurring is linear, so the blurred render is the canvas plus the sum
of each item's blurred contribution. Physical items never overlap, so what is
under an item is always canvas, and each (item, turn) has one blurred "stamp",
the same wherever it goes. A move is a few stamps added and subtracted over a
window, then that window compared in OKLab: no re-render, no re-blur. The
harness checks the incremental score against a rebuild from scratch.

## Collision

A 0.5 mm occupancy grid. An item at a pose claims every cell whose centre is
within gap/2 + cellDiag/2 + one photo-pixel diagonal of it (by the item's exact
distance transform). Two items that claim no common cell are provably at least
the gap apart (the proof is in core/collide.js). Positions live on the grid, so
footprints are cached per (item, turn) as row runs. The harness checks every
accepted pose against core/legal.js, which measures the items' actual pixels.

Collision is a hard constraint in every solver, so every layout ever held is
buildable and Stop is always safe; the legalize stage repairs layouts loaded
under different settings.

## Determinism

One seeded stream per run; slices only decide when control returns. The
annealing schedule counts moves, not seconds. The harness checks a run sliced
three units at a time against an unsliced one.

## Decisions (2026-11-27, with the user)

v1 = inventory → target → greedy + annealing + legalize → printable guide, plus
save/load. Calibration by markers, corners or scale; several photos per
project; knolled turning by default; 2 mm minimum gap; no overhang by default;
HTML guide (print to PDF); `.knoll.json`. Extras: canvas-color suggestion,
sample inventories, difference map, white balance from the background.
Later: manual layout editing, locks, variants, undo; digital collage mode (flip,
scale, duplicates, overlap); importance map; posterize; region-assignment
solver; "what would help" hints; on-screen build mode; item library.
