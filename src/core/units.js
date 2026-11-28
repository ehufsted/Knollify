// Units. EVERYTHING INSIDE IS MILLIMETERS. Inches exist only at the app's
// edges: the fields a person types into and the numbers shown back.
// (From Photo2Mosaic's core/units.js.)

export const MM_PER_IN = 25.4;
export const toMm = (v, units) => (units === 'in' ? v * MM_PER_IN : v);
export const fromMm = (v, units) => (units === 'in' ? v / MM_PER_IN : v);

/** A length for a note: '20 mm' or '0.79 in'. */
export const lenText = (mm, units, dp) => (units === 'in'
  ? `${(mm / MM_PER_IN).toFixed(dp ?? 2)} in`
  : `${(+mm).toFixed(dp ?? 0)} mm`);

/** A bare number in the units, for tables: '123' (mm) or '4.84' (in). */
export const lenNum = (mm, units, dp) => (units === 'in'
  ? (mm / MM_PER_IN).toFixed(dp ?? 2)
  : (+mm).toFixed(dp ?? 0));

export const areaText = (mm2, units) => (units === 'in'
  ? `${(mm2 / (MM_PER_IN * MM_PER_IN)).toFixed(1)} in²`
  : mm2 >= 1e5 ? `${(mm2 / 1e6).toFixed(3)} m²` : `${Math.round(mm2)} mm²`);
