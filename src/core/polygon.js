// The one polygon measure contour.js needs. Polygons here are {xs, ys}.
// (From Photo2Mosaic's core/polygon.js.)

export function polyArea(P) {
  const { xs, ys } = P, n = xs.length;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    a += xs[i] * ys[j] - xs[j] * ys[i];
  }
  return a / 2;
}
