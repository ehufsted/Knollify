# Knollify

Photograph about a hundred loose objects, choose a picture, and get a plan for
arranging those objects so that, seen from across the room, they look like the
picture: a printable, true-size build guide.

- **Inventory:** photograph the objects from above on a plain background, not
  touching. Knollify finds each one, measures it in millimetres, and cuts it out.
  Fix what it got wrong: delete, merge, split with a drawn line, rename, set a
  quantity (one photo can stand for several identical objects), exclude. Several
  photos can go into one inventory.
- **Scale:** four printed corner markers (found automatically, and they correct
  perspective too), four corners of a background of known size, or a flatbed
  scan's DPI. A sample inventory is built in, to try everything without a camera.
- **Target:** any picture, cropped to the canvas, with brightness, contrast,
  saturation and a simplifying blur. Match on tone (light and dark), color, or a
  blend. A fit check says how much of the canvas your items can cover and
  suggests a size; *Suggest* picks the canvas color that helps most, since bare
  canvas shows between the objects. *Fit to objects* (on by default) stretches
  a flat, pale or murky picture onto the range of tones your objects and canvas
  can actually show, in a straight line so nothing posterizes; a picture that
  already spans that range is left alone. *Tones and colors* also tones down
  saturation the objects cannot reach.
- **Arrange:** each object is used once, never overlapping, at least the minimum
  gap from its neighbours, turned **knolled** (its long side along x or y, the
  default), in fixed steps, or freely. Greedy placement, then simulated annealing;
  the layout improves on screen and Stop keeps the best so far. Same settings and
  seed, same layout.
- **Edit by hand** in the Layout view: drag to move (blocked where it would
  clash), R to turn, L to lock, Delete to send an item to the tray of unused
  ones, then click one in the tray and click the canvas to place it; undo and
  redo. Edits obey the same gap and edge rules as the solver, and the score
  updates as you go. *Arrange* and *Refine* leave locked items where they are.
- **See it:** side by side with the target, overlaid, or wiped; *Squint* blurs it
  as the eye does from the viewing distance; *Difference* shows where it misses.
- **Build it:** a printable guide (save it as PDF from the print dialog): an
  overview with a sheet map, the whole layout numbered on one page, an item key
  with every object turned as placed, the inventory photos with every object
  outlined and numbered (to find each one), a coordinate table (also as CSV),
  and 1:1 sheets tiled over Letter or A4 with outlines,
  numbers, an alignment grid, crop marks and a 100 mm test bar on every sheet.
  Also PNG, true-size SVG and layout JSON. Every object has one number
  everywhere, its inventory number: the objects in the inventory photos counted
  in reading order (rows top to bottom, each left to right, photo after photo),
  so a number read off a sheet is quick to find on the table.
- **Projects** are single `.knoll.json` files you keep (original photos inside,
  every manual fix kept). Unsaved work is also kept in the browser as a safety
  copy and offered back after a crash.

Everything runs in the browser; no photo leaves your computer.

## Run it

No install. From this folder:

```
powershell -ExecutionPolicy Bypass -File serve.ps1
```

then open <http://localhost:8080/>. (Any static server works; the page only has
to be served over HTTP, not opened as a file.)

## Taking the inventory photo

- Straight down, the whole background in frame, in soft even light (no glare,
  faint shadows).
- A matte background that contrasts with the objects; objects not touching.
- For scale, print the corner markers (*Print corner markers…*), lay one at each
  corner of the background, measure the distance between their centre dots and
  enter it. Or use a background of known size, or a flatbed scanner.

## Tests

`verify.html` runs the harness in a browser (serve the folder, open
<http://localhost:8080/verify.html>), or headless:

```
powershell -ExecutionPolicy Bypass -File run-tests.ps1
```

It checks calibration (markers found to a fraction of a pixel in a tilted photo),
segmentation against synthetic photos with known objects, that every pose the
collision grid accepts passes an independent exact check, that the incremental
score equals a full rebuild, that the solvers improve the score, stay legal and
are deterministic however they are sliced, and that projects and the guide
survive a round trip. See [docs/architecture.md](docs/architecture.md).

## License

GPL-3.0; see [LICENSE](LICENSE).
