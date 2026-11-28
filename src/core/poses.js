// Rotation modes, and the one formula every part of the engine turns items by.
//
// A pose turns an item by θ = −axis + k·step (degrees in `step`), where axis
// is the item's long axis as it lay in the photo (core/items.js). So k = 0
// puts the long axis along the canvas's x, and:
//
//   knolled  step 90: long axis along x or y, either way round (4 turns)
//   snap     step N:  360/N turns, starting from the knolled ones
//   free     step 1:  any whole degree (finer is not buildable by hand anyway)
//
// θ is in y-down canvas coordinates, so a positive θ turns clockwise on screen,
// the same sense as SVG's rotate() and canvas's ctx.rotate(). Local item
// coordinates (crop px relative to the centroid, in mm) map to the canvas as
//   x = cx + cos θ·u − sin θ·v,   y = cy + sin θ·u + cos θ·v.

export const ROTATIONS = {
  knolled: { label: 'Knolled (long side along x or y)' },
  snap: { label: 'Snap to steps' },
  free: { label: 'Free (any angle)' },
};

/** Degrees between allowed turns. */
export function angleStep(c) {
  if (c.rotation === 'free') return 1;
  if (c.rotation === 'snap') {
    const s = Math.round(c.snapDeg || 15);
    return 360 % s === 0 && s >= 1 && s <= 180 ? s : 15;
  }
  return 90;
}

export const turns = (step) => Math.round(360 / step);

/** θ in radians for turn k of an item. */
export const poseTheta = (item, k, step) => -item.axis + (k * step * Math.PI) / 180;

/** θ in degrees in [0, 360), for display and the build guide. */
export function poseDeg(item, k, step) {
  const d = (poseTheta(item, k, step) * 180) / Math.PI;
  return ((d % 360) + 360) % 360;
}

/** Snap-step values the UI offers (divisors of 360). */
export const SNAP_STEPS = [5, 10, 15, 30, 45, 60];
