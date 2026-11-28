# Found-Object Image Approximator — Design Document

Nov 27, 2026 · @Esteban

## Overview

The app turns a top-down photo of roughly 100 loose objects (the **inventory**) into a placement plan that arranges those objects to approximate a second picture (the **target**). The main output is a printable, real-scale **physical build guide**. A **digital collage** mode with looser rules is a secondary option that shares the same engine.

### Goals

- Detect and measure every object in an inventory photo with minimal manual cleanup.
- Produce a free-placement arrangement (translation + rotation) that a person can physically build, using each object at most once, with no overlap.
- Offer a digital mode that also allows flipping, resizing, duplication and overlap.
- Support several interchangeable optimization algorithms so they can be compared and tuned.
- Run as a web app; projects are saved to and loaded from the user's own computer as files.

### Non-goals (v1)

- User accounts, cloud storage or sharing infrastructure.
- Objects with holes or transparency (assumed not to occur).
- Stacking objects in physical mode.
- 3D effects: object height, shadows cast in the final build, or viewing angles other than straight down.
- Prescribing the implementation stack (libraries, rendering technology); that is left to engineering.

## Glossary

| Term | Meaning |
| --- | --- |
| Inventory photo | Top-down photo of the objects on a solid, known background color, with no objects touching. |
| Item | One detected object: its cutout image, mask, real-world size and descriptors. |
| Target | The image the arrangement should resemble. |
| Canvas | The build area: a real-world rectangle (e.g. 60 × 40 cm) with its own background color. |
| Placement | One item's pose on the canvas: position (x, y), rotation θ, and in digital mode also flip, scale and z-order. |
| Layout | The full set of placements: the solution the app produces. |
| Render | The layout drawn as an image, used to score it against the target and to preview it. |
| Objective | The number the optimizer minimizes: how different the render is from the target, plus penalties. |
| Solver | One interchangeable optimization algorithm that produces a layout. |
| Project | Everything a user needs to resume work, saved as one file on their computer. |

## Modes and constraints

Both modes use the same pipeline and solvers. What differs is the set of allowed transforms and hard constraints, which is passed to the solver as a configuration object.

| Rule | Physical mode | Digital mode |
| --- | --- | --- |
| Translation | Yes | Yes |
| Rotation | Yes, any angle (option: snap to N steps) | Yes, any angle |
| Flip (mirror) | No | Optional |
| Resize | No; items stay at real size | Optional, with min/max scale limits |
| Duplicate items | No; each item used at most once | Optional, with optional per-item max count |
| Overlap | Not allowed | Optional, with z-order |
| Hang off canvas edge | Optional, with max overhang (% of item area) | Optional |
| Unused items | Allowed; reported in the results | Allowed |

### Notes

- **Flip in physical mode** is excluded by default because most objects look different upside-down. A future per-item "flippable" flag could allow it for flat, two-sided items.
- **Edge overhang** is measured as the share of an item's area outside the canvas. Overhanging parts are not scored (they are off the picture) but the item still counts as used.
- **Minimum gap** (physical mode): an optional clearance between items in mm, so the build tolerates placement error. Default 0.
- **Item quantity**: the inventory review step lets the user say an item exists N times, so one photo can stand for several identical objects. In physical mode the solver then treats it as N separate items.

## User workflow

&#91;embedded content: user workflow · 6 steps, 1 loop\]

Users can go back to any earlier step. Changing the inventory or the target marks existing layouts as out of date rather than deleting them.

## Inventory capture

The inventory step turns one or more photos into a list of items with accurate masks and real-world sizes. A short review screen lets the user fix anything detection got wrong.

### Photo requirements (shown to the user as guidance)

- Camera roughly straight above the surface.
- Solid background whose color contrasts with the objects; matte, not glossy.
- Even, diffuse light to keep shadows faint and avoid glare.
- Objects not touching, with a small gap between them.
- A scale reference in frame (see below).

### Scale and perspective calibration

Physical mode needs millimetres per pixel. Supported methods, in order of preference:

1. **Printed calibration sheet or corner markers**: the app provides a printable PDF with machine-readable markers at known spacing. Detecting them gives both scale and perspective correction.
2. **Known background size**: the user enters the background's dimensions and confirms its four corners.
3. **Reference object**: the user marks an object of known size (e.g. a coin) and enters its diameter.

The photo is rectified to a true top-down view before segmentation. The project stores the scale (mm/px) and the method used.

### Segmentation

Required behavior (method left to engineering):

- Separate objects from the background using the background color, sampled automatically and adjustable by the user (eyedropper + tolerance slider).
- Remove faint shadows and small specks; fill small gaps in masks. Objects have no holes, so each mask is a single filled region.
- Split the photo into one region per object.
- Flag likely problems: regions that are unusually large (possibly touching objects), tiny (noise), or cut off by the photo edge.

### Review and correction screen

- Grid of detected items plus an overlay of outlines on the photo.
- Actions: delete, merge two regions, split a region (draw a cut line), refine an outline (brush add/remove), set quantity, rename, exclude from solving.
- Flagged items are highlighted first.
- Multiple inventory photos can be added to one project; their items join one inventory. Each photo keeps its own calibration.

### Data stored per item

| Field | Purpose |
| --- | --- |
| ID, name, quantity, source photo | Bookkeeping and build guide labels |
| Cutout image (RGBA, background removed) | Rendering and preview |
| Mask and outline polygon | Collision checks, rendering, printing outlines |
| Real-world size: area (mm²), bounding box, longest dimension | Physical scaling and packing |
| Centroid and principal axis | Rotation reference, build instructions |
| Color summary: mean and dominant colors in a perceptual color space, luminance | Fast matching and solver heuristics |
| Optional: color layout (e.g. a small downsampled patch), edge/texture direction | Better matching for multi-colored or striped items |
| Flags: excluded, locked | Solver control |

## Target preparation

The target step defines what the layout should look like and how large the build is. Simplifying the target usually improves results more than any solver change.

- **Canvas size**: the user enters real-world width and height (mm, cm or inches). The target is cropped to that aspect ratio with a draggable crop box.
- **Fit check**: the app compares the total item area with the canvas area and warns when coverage will be low (e.g. "your items cover about 35% of this canvas; consider a smaller canvas"). It suggests a canvas size for a chosen coverage.
- **Canvas background color**: chosen by the user (eyedropper from the target, or the color of the surface they will build on). Empty space is rendered in this color, so it acts as a usable "color" in the picture.
- **Adjustments**: brightness, contrast, saturation, posterize (reduce to N colors), blur, and optional background removal of the target subject.
- **Importance map**: the user paints areas that matter more (faces, eyes, a logo) or less. The objective weights errors by this map. Default: uniform.
- **Matching style**: a setting that chooses what the objective compares:
  - *Tone*: light vs dark only. Best when item colors don't resemble the target's.
  - *Color*: full perceptual color difference.
  - *Blend*: a weighted mix, with a slider.
- The prepared target (after adjustments) is what solvers see. The original is kept in the project so adjustments can be changed later.

## Optimization engine

The engine searches for the layout whose render best matches the prepared target under the active mode's constraints. Solvers are pluggable behind one interface, so several algorithms can be built, compared and combined.

### Objective

The layout is rendered at a working resolution and compared with the target the way a viewer sees it: both images are blurred to approximate viewing distance, then compared per pixel in a perceptual color space, weighted by the importance map. A second, sharper scale with lower weight keeps edges and fine features from being ignored.

```latex
E(L) = \sum_{s \in \{\text{coarse},\,\text{fine}\}} \alpha_s \sum_{p} w(p)\, d\big(B_s[R(L)](p),\; B_s[T](p)\big) \;+\; \lambda_o\, \text{Overlap}(L) \;+\; \lambda_e\, \text{Overhang}(L) \;+\; \lambda_g\, \text{Gap}(L)
```

- R(L) = the render of layout L; T = prepared target; B\_s = blur at scale s; w = importance map.
- d = tone difference, color difference, or a blend, per the matching style.
- Penalty terms are zero for a legal layout. Solvers may treat constraints as hard (reject illegal moves) or soft (penalty that grows during the run), but **the final physical layout must be legal**.
- Viewing distance is a user setting (e.g. "viewed from 2 m") that sets the coarse blur relative to the canvas size.

### Constraints

- **Collision**: item outlines must not intersect (physical mode), within an accuracy of about 0.5 mm at real scale, plus any minimum gap.
- **Edge overhang**: off-canvas share of each item ≤ the configured maximum (0 when overhang is disabled).
- **Inventory**: each item used at most its quantity (physical); duplication and scale limits per digital settings.
- **Locked placements**: items the user pinned keep their pose; solvers work around them.

### Solver interface

Every solver receives the same input and emits the same output, so the UI, benchmarking and project files do not depend on which one ran.

- **Input**: items, prepared target + importance map, canvas, constraint config, objective config, random seed, optional starting layout, locked placements, time or iteration budget.
- **Output**: a stream of progress events (current best layout, score, iteration, elapsed time), then a final layout and score.
- **Control**: start, pause, resume, stop (keeping the best so far).
- **Determinism**: the same input and seed produce the same result.
- **Responsiveness**: solving must not freeze the UI.
- **Chaining**: a solver can start from another's output, so pipelines like "greedy, then refine, then legalize" are configurations, not new code.

Scoring will run millions of times. Updating the score only in the area a move touches (instead of re-rendering everything) is expected to matter more than the choice of algorithm.

### Candidate algorithms to evaluate

| Solver | How it works | Expected strengths | Expected weaknesses |
| --- | --- | --- | --- |
| Greedy constructive | Order items (e.g. largest first); for each, sample many poses and keep the one that lowers E most; skip if none helps. | Fast; simple; good baseline and starting point for others. | Early choices are never revisited; leaves awkward gaps. |
| Best-next greedy ("Primitive"-style) | At each step, try random (item, pose) pairs, hill-climb the best few, place the winner. Repeat until no item improves E. | Spends items where they help most; strong visual results per item. | Slower per step; still never revisits placements. |
| Simulated annealing | Start from a layout; apply random moves (nudge, rotate, swap two items, swap placed for unused, add, remove), accepting worse moves with decreasing probability. | Escapes local optima; handles all constraints; good refiner. | Needs tuning (temperature, move mix); can be slow to converge. |
| Region assignment | Split the target into regions sized like the items; assign items to regions by color/size cost with an optimal assignment method; then refine poses locally. | Uses global matching; good color fidelity; fast. | Regions rarely fit item shapes; needs a refinement pass. |
| Evolutionary | A population of layouts improved by mutation and crossover over generations. | Explores widely; easy to parallelize. | Expensive per generation; crossover of layouts often creates collisions. |
| Continuous refinement | Treat positions, angles (and scale, in digital mode) as continuous values and follow the gradient of a smoothed objective, with overlap as a penalty. | Precise final fit; very good for digital mode. | Can't choose which items to use; needs a starting layout. |
| Legalizer (post-process) | Push overlapping items apart and pull overhangs back in with minimal movement; re-score. | Guarantees a buildable result from any solver. | Can lower quality if overlaps were large. |

**Recommended starting pipeline**: greedy constructive → simulated annealing → legalizer. Build the greedy solver first, as it is the baseline every other solver is measured against.

## Results and manual editing

The results screen shows the layout improving live and lets the user take over by hand at any point.

### Viewing

- **Live preview** that updates as the solver improves, with score and elapsed time; a Stop button keeps the best result so far.
- **Comparison views**: side by side, overlay with an opacity slider, and a wipe slider.
- **"Squint" toggle**: blurs the preview to show how it reads from a distance.
- **Stats**: items used / unused, canvas coverage %, score, and score per region (a heat map of where the result differs most from the target).

### Editing

- Select, drag and rotate items on the canvas; illegal positions (collision, overhang) are highlighted and blocked in physical mode.
- **Lock** items so later solver runs keep them.
- **Re-run around locks**, or re-run only inside a selected area.
- Add an unused item from a tray, or remove a placed item back to the tray.
- Undo / redo for all edits.

### Exploring

- **Variants**: run several seeds or solvers, then compare thumbnails and keep one or more.
- **Settings per run**: solver or pipeline, time budget, matching style, viewing distance. Each saved variant records the settings that produced it.

## Outputs and exports

The physical build guide is the primary output. Everything else is an export of the same layout.

### Physical build guide (PDF)

- **1:1 placement sheets**: item outlines at true scale, each numbered, tiled across standard paper sizes (A4 / US Letter) with alignment marks and page grid coordinates for taping together. Option: outlines only, or outlines filled with the item's photo.
- **Overview page**: the full layout at reduced scale, the target thumbnail, canvas size and page map.
- **Item key**: thumbnail, number, name and rotation for every placed item; a separate list of unused items.
- **Build order**: a suggested sequence (e.g. largest first, or center outward) shown as numbered steps, a few items per step.
- **Coordinate table**: each item's center (mm from the canvas's top-left corner) and rotation, for users who measure instead of using printed sheets.

### On-screen build mode

Step-by-step view that highlights the next item(s) to place and where, with a progress counter. Useful on a tablet beside the build.

### Other exports

| Export | Contents |
| --- | --- |
| PNG | Rendered layout at a chosen resolution, optionally side by side with the target |
| SVG | Layout with embedded item images and outlines as separate elements |
| Layout JSON | Placements only (item IDs, poses), for tooling and testing |
| Project file | Everything needed to resume work (see the next section) |

**Future idea**: an augmented-reality guide that overlays the next placement on a live camera view of the build area.

## Project save and load

A project is one self-contained file the user saves to and opens from their own computer; there is no server-side storage.

### Behavior

- **Save** writes the whole project to one file; **Save as** picks a new name. Where the browser allows it, Save writes back to the file that was opened; otherwise it downloads a new copy.
- **Open** loads a project file and restores every screen to where the user left off.
- **Unsaved changes** indicator, and a warning before closing the tab with unsaved work.
- **Crash recovery**: a periodic local autosave in the browser, offered on next launch. This is a safety net only; the file on disk stays the real copy.
- **Item library export/import**: save just the inventory (items + calibration) to reuse the same objects in a new project.

### File format

One archive file with a distinctive extension (name to be decided), containing:

| Part | Contents |
| --- | --- |
| Manifest | Format version, app version, created/modified dates, project name |
| Inventory photos | Original images as imported |
| Calibration | Per photo: method, scale (mm/px), perspective correction |
| Items | Per item: all fields from the inventory table; cutout image and mask as files |
| Target | Original image, adjustment settings, crop, importance map |
| Canvas | Size, units, background color, viewing distance |
| Settings | Mode, constraint config, matching style |
| Layouts | One or more saved variants: placements, score, solver + settings + seed that produced it, locks |

### Requirements

- **Versioned**: every file records its format version; newer app versions open older files through explicit migrations.
- **Re-derivable**: anything costly to recompute (masks, descriptors) is stored, but the originals are kept so it can be recomputed if the method improves.
- **Size**: target under about 50 MB for a typical 100-item project; images may be compressed.
- **Validation**: a corrupt or foreign file gives a clear error, never a half-loaded project.

## Non-functional requirements

| Area | Requirement |
| --- | --- |
| Platform | Web app on current desktop browsers (Chrome, Edge, Firefox, Safari). Tablet support for build mode; phone support for photo capture is a stretch goal. |
| Privacy | Photos and projects stay on the user's device by default. Any feature that sends images elsewhere must be opt-in and say so. |
| Detection speed | Inventory of about 100 items segmented in under 10 s on a typical laptop. |
| Solve speed | First useful preview within 5 s; a good result within 1–2 minutes on default settings for 100 items. |
| Responsiveness | The UI stays interactive during detection and solving. |
| Accuracy | Item sizes within 1–2% of true size with calibration markers; collision checks within about 0.5 mm. |
| Print accuracy | Printed sheets at true scale (with a printed test ruler so users can verify their printer isn't scaling). |
| Accessibility | Keyboard-operable controls, readable contrast, color never the only signal of an error. |
| Reproducibility | Same project, solver, settings and seed give the same layout. |

## Algorithm evaluation and testing

Solvers are compared on a fixed benchmark set with the same budget, so choices are based on measurements, not impressions.

### Benchmark set

- **Inventories** (at least 4, about 100 items each): uniform-ish items (e.g. LEGO), mixed household objects, mostly one color, and widely varied sizes. Plus 2 synthetic inventories of generated shapes with known sizes, for testing without photography.
- **Targets** (at least 6): a face portrait, a simple logo / high-contrast graphic, a landscape, text, a low-detail silhouette, and a busy photo.
- **Canvas sizes**: low, medium and high coverage relative to total item area.

### Metrics

| Metric | Why it matters |
| --- | --- |
| Final objective score | Main quality number |
| Score vs time curve | How quickly a solver becomes useful; shown as a chart in the benchmark report |
| Independent similarity score (a standard image-similarity measure not used in the objective) | Guards against solvers gaming the objective |
| Items used, coverage % | Practical build quality |
| Legality | Physical layouts must have zero collisions after the legalizer |
| Variance across seeds | Consistency |
| Human rating | Small blind panel ranks results; the final arbiter of "looks like the target" |

### Testing

- **Benchmark harness**: runs any solver or pipeline on the benchmark set from the command line or a developer page, and writes a comparison report. Runs on every solver change.
- **Unit tests**: collision and overhang checks against hand-made cases; scoring against known images; save/load round-trip without loss; migrations on old sample files.
- **Segmentation tests**: labeled inventory photos with expected item counts and sizes; track count accuracy and size error.
- **Physical check**: before each release, build at least one printed guide and confirm items fit their outlines.

## Milestones, risks and open questions

### Milestones

Phases are ordered by dependency; durations are for engineering to estimate.

1. **Foundations**: project file format with save/load, data model, synthetic inventories, scoring function, benchmark harness skeleton.
2. **Inventory**: calibration (markers first), segmentation, review/correction screen.
3. **Target and baseline solver**: target preparation, greedy constructive solver, live preview, legality checks.
4. **Physical output**: legalizer, printable 1:1 build guide, coordinate table, test ruler. *End of this phase = first usable version.*
5. **Solver exploration**: simulated annealing, best-next greedy, region assignment; benchmark them and pick defaults.
6. **Editing and variants**: manual editing, locks, re-run around locks, variants, undo/redo.
7. **Digital mode**: flip, scale, duplication, overlap; continuous refinement solver; PNG/SVG export.
8. **Polish**: on-screen build mode, item library import/export, accessibility pass.

### Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Poor photos (shadows, glare, perspective) break segmentation | Wrong item shapes and sizes; bad builds | Capture guidance, calibration sheet, fast correction tools, flagged-item review |
| With about 100 items, results only loosely resemble the target | Users feel the app "doesn't work" | Fit check, canvas size suggestion, tone mode, target simplification, squint view, honest coverage stats |
| Solvers too slow in the browser | Long waits | Incremental scoring, live preview, stop anytime, time budgets |
| Printer scaling distorts the guide | Items don't fit outlines | Test ruler on every sheet, print-at-100% instructions |
| Real placement error accumulates during the build | Final build drifts from plan | Minimum-gap option, alignment marks, coordinate table |
| Project files grow large | Slow save/load | Image compression, size target, store originals once |

### Open questions

- [ ] Should physical rotation default to free angles or snap to steps (e.g. 15°) for easier building?
- [ ] Should a per-item "flippable" flag be allowed in physical mode?
- [ ] Is phone capture (camera directly in the app) needed in v1, or is file upload enough?
- [ ] Which project file extension and app name?
- [ ] Should the app suggest which items are missing (e.g. "more dark, small items would help")?
- [ ] Is any opt-in cloud feature (sharing, backup) wanted later, and does it affect the file format now?
