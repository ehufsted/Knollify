// The resolution a file says it was made at, for flatbed scans: a scanner
// writes its true dots per inch, which is the scale with no calibration at all.
//
// Read from the bytes: JPEG's JFIF density or EXIF XResolution, PNG's pHYs.
// Cameras and screenshots write 72 or 96 (meaning nothing), so callers treat
// anything under SCAN_MIN_DPI as "not a scan".

export const SCAN_MIN_DPI = 150;

/**
 * @param {Uint8Array} b  the file's bytes
 * @returns {number|null} dots per inch, or null when the file does not say
 */
export function readDpi(b) {
  if (!b || b.length < 24) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return pngDpi(b);
  if (b[0] === 0xff && b[1] === 0xd8) return jpegDpi(b);
  return null;
}

function pngDpi(b) {
  let p = 8;
  while (p + 12 <= b.length) {
    const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === 'pHYs' && len >= 9) {
      const q = p + 8;
      const ppm = ((b[q] << 24) | (b[q + 1] << 16) | (b[q + 2] << 8) | b[q + 3]) >>> 0;
      return b[q + 8] === 1 && ppm > 0 ? Math.round(ppm * 0.0254) : null;
    }
    if (type === 'IDAT' || type === 'IEND') return null;
    p += 12 + len;
  }
  return null;
}

function jpegDpi(b) {
  let p = 2, jfif = null, exif = null;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) break;          // start of scan / end
    const len = (b[p + 2] << 8) | b[p + 3];
    const s = p + 4;
    if (marker === 0xe0 && b[s] === 0x4a && b[s + 1] === 0x46 && b[s + 2] === 0x49 && b[s + 3] === 0x46) {
      const units = b[s + 7], xd = (b[s + 8] << 8) | b[s + 9];
      if (units === 1 && xd > 0) jfif = xd;
      else if (units === 2 && xd > 0) jfif = Math.round(xd * 2.54);
    } else if (marker === 0xe1 && b[s] === 0x45 && b[s + 1] === 0x78 && b[s + 2] === 0x69 && b[s + 3] === 0x66) {
      exif = exifDpi(b, s + 6);
    }
    p += 2 + len;
  }
  return exif || jfif;
}

/** XResolution (0x011a) with ResolutionUnit (0x0128) from IFD0 of the TIFF block at `t`. */
function exifDpi(b, t) {
  const le = b[t] === 0x49;
  const u16 = (o) => (le ? b[t + o] | (b[t + o + 1] << 8) : (b[t + o] << 8) | b[t + o + 1]);
  const u32 = (o) => (le
    ? (b[t + o] | (b[t + o + 1] << 8) | (b[t + o + 2] << 16) | (b[t + o + 3] << 24)) >>> 0
    : ((b[t + o] << 24) | (b[t + o + 1] << 16) | (b[t + o + 2] << 8) | b[t + o + 3]) >>> 0);
  try {
    const ifd = u32(4);
    const n = u16(ifd);
    let xres = null, unit = 2;
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + 12 * i;
      const tag = u16(e);
      if (tag === 0x011a) { const off = u32(e + 8); const den = u32(off + 4); xres = den ? u32(off) / den : null; }
      if (tag === 0x0128) unit = u16(e + 8);
    }
    if (!(xres > 0)) return null;
    return Math.round(unit === 3 ? xres * 2.54 : xres);
  } catch {
    return null;
  }
}
