// Synthetic inventories: a generated top-down "photo" of loose objects on a
// plain background, at a known scale, with faint shadows and sensor noise.
//
// It goes through the same segmentation as a real photo, so it is both the
// app's "try a sample" inventory and the harness's ground truth: every object's
// true area (the coverage actually drawn) and centre are known.
//
// Kinds: buttons (discs with a rim and thread dots), sticks (rounded bars with
// grain), leaves (lenses with a midrib), bricks (rectangles with studs),
// pebbles (lumpy blobs with speckle) and coins (metallic discs). Colors are
// spread from dark to light and dull to bright, so a target has tones to use.

import { mulberry32 } from '../shim/random.js';
import { toEncoded, hexToLinear, rgbToOKLab, deltaE } from './color.js';

export const SAMPLES = {
  mixed: { label: 'Odds and ends', kinds: ['button', 'stick', 'leaf', 'brick', 'pebble', 'coin'], count: 100 },
  bricks: { label: 'Bricks', kinds: ['brick'], count: 100 },
  leaves: { label: 'Leaves and pebbles', kinds: ['leaf', 'pebble'], count: 90 },
};

const PALETTES = {
  button: ['#1b1b1f', '#f2efe6', '#c0392b', '#2c5aa0', '#e8b923', '#6b3e26', '#7fb069', '#d77fa1', '#3d3d45', '#9ec1e0'],
  stick: ['#8a5a2b', '#b07d48', '#d9b382', '#5b3a1e', '#3a2a1a', '#e3cfa3'],
  leaf: ['#2f6b2f', '#7a9a3a', '#c8a02a', '#c2571a', '#8e2a1e', '#4a3b1f', '#a8b84a'],
  brick: ['#c4281c', '#0d69ab', '#f5cd2f', '#27251f', '#f2f3f2', '#237841', '#a0a5a9', '#6c6e68', '#da8540', '#4b974b', '#923978', '#ffffff'],
  pebble: ['#8d8a83', '#5e5a55', '#c9c2b5', '#3b3936', '#a39382', '#e6e0d4', '#6f6250'],
  coin: ['#c9a227', '#b8b8b8', '#b87333', '#8f8f8f'],
};

/**
 * @param {string} name  a key of SAMPLES
 * @param {number} seed
 * @param {{pxPerMm?: number, count?: number}} o
 * @returns {{rgba, pxPerMm, widthMm, heightMm, bgHex, truth: Array<{kind, cx, cy, areaMm2}>}}
 */
export function synthPhoto(name, seed = 1, o = {}) {
  const spec = SAMPLES[name] || SAMPLES.mixed;
  const rand = mulberry32(seed * 7919 + 13);
  const R = o.pxPerMm || 3;
  const count = o.count || spec.count;
  const bg = hexToLinear(o.bgHex || '#c9c6c0');
  const objs = [];
  for (let i = 0; i < count; i++) objs.push(makeObject(spec.kinds[Math.floor(rand() * spec.kinds.length)], rand, bg));
  const totalArea = objs.reduce((s, b) => s + b.approxArea, 0);
  const aspect = 1.45;
  const area = totalArea / 0.3;
  const heightMm = Math.round(Math.sqrt(area / aspect)), widthMm = Math.round(heightMm * aspect);
  // place largest first, by rejection on a 1 mm occupancy grid of the shapes grown by the gap
  const order = objs.map((b, i) => i).sort((a, b) => objs[b].approxArea - objs[a].approxArea);
  const placed = [];
  const margin = 8, gap = 4;
  const gw = widthMm, gh = heightMm, occ = new Uint8Array(gw * gh);
  for (const i of order) {
    const b = objs[i];
    const cells = shapeCells(b, gap);
    for (let tries = 0; tries < 3000; tries++) {
      const x = Math.round(margin + b.radius + rand() * (widthMm - 2 * margin - 2 * b.radius));
      const y = Math.round(margin + b.radius + rand() * (heightMm - 2 * margin - 2 * b.radius));
      let free = true;
      for (let t = 0; t < cells.length && free; t += 2) {
        const cx = x + cells[t], cy = y + cells[t + 1];
        if (cx < 0 || cy < 0 || cx >= gw || cy >= gh || occ[cy * gw + cx]) free = false;
      }
      if (!free) continue;
      for (let t = 0; t < cells.length; t += 2) occ[(y + cells[t + 1]) * gw + x + cells[t]] = 1;
      b.x = x; b.y = y; placed.push(b);
      break;
    }
  }
  const W = Math.round(widthMm * R), H = Math.round(heightMm * R);
  const img = new Float32Array(W * H * 3);
  for (let p = 0; p < W * H; p++) { img[3 * p] = bg[0]; img[3 * p + 1] = bg[1]; img[3 * p + 2] = bg[2]; }

  // shadows first: each object's silhouette, offset and softened, darkens the background a little
  const shade = new Float32Array(W * H);
  for (const b of placed) stamp(b, R, W, H, (p, cov) => { shade[p] = Math.max(shade[p], cov); }, 1.2, 1.2, 1.15);
  const soft = boxBlur(shade, W, H, Math.round(1.2 * R));
  for (let p = 0; p < W * H; p++) {
    const k = 1 - 0.12 * soft[p];
    img[3 * p] *= k; img[3 * p + 1] *= k; img[3 * p + 2] *= k;
  }

  const truth = [];
  for (const b of placed) {
    let cov = 0;
    stamp(b, R, W, H, (p, c, u, v) => {
      const col = b.color(u, v);
      for (let ch = 0; ch < 3; ch++) img[3 * p + ch] = img[3 * p + ch] * (1 - c) + col[ch] * c;
      cov += c;
    });
    truth.push({ kind: b.kind, cx: b.x, cy: b.y, areaMm2: cov / (R * R) });
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) {
    for (let ch = 0; ch < 3; ch++) data[4 * p + ch] = Math.round(255 * toEncoded(img[3 * p + ch]) + (rand() - 0.5) * 5);
    data[4 * p + 3] = 255;
  }
  return { rgba: { width: W, height: H, data }, pxPerMm: R, widthMm: W / R, heightMm: H / R, bgHex: o.bgHex || '#c9c6c0', truth };
}

/**
 * Visit the pixels an object covers: fn(pixel, coverage 0..1, u, v) with
 * (u, v) the object-local mm of the pixel centre. 4×4 supersampling for the
 * coverage. `dx, dy, grow` offset and enlarge the silhouette (for shadows).
 */
function stamp(b, R, W, H, fn, dx = 0, dy = 0, grow = 1) {
  const r = b.radius * grow + 1;
  const x0 = Math.max(0, Math.floor((b.x + dx - r) * R)), x1 = Math.min(W - 1, Math.ceil((b.x + dx + r) * R));
  const y0 = Math.max(0, Math.floor((b.y + dy - r) * R)), y1 = Math.min(H - 1, Math.ceil((b.y + dy + r) * R));
  const c = Math.cos(b.rot), s = Math.sin(b.rot);
  const local = (X, Y) => {
    const wx = X / R - b.x - dx, wy = Y / R - b.y - dy;
    return [(wx * c + wy * s) / grow, (-wx * s + wy * c) / grow];
  };
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let n = 0;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const [u, v] = local(x + (i + 0.5) / 4, y + (j + 0.5) / 4);
        if (b.inside(u, v)) n++;
      }
      if (!n) continue;
      const [u, v] = local(x + 0.5, y + 0.5);
      fn(y * W + x, n / 16, u, v);
    }
  }
}

/** The 1 mm cells (offsets from the centre) within `gap` of the object's shape. */
function shapeCells(b, gap) {
  const r = Math.ceil(b.radius + gap + 1);
  const c = Math.cos(b.rot), s = Math.sin(b.rot);
  const n = 2 * r + 1, on = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const wx = i - r, wy = j - r;
    if (b.inside(wx * c + wy * s, -wx * s + wy * c)) on[j * n + i] = 1;
  }
  const g = Math.ceil(gap), out = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let hit = false;
    for (let dj = -g; dj <= g && !hit; dj++) for (let di = -g; di <= g; di++) {
      if (di * di + dj * dj > (gap + 1) * (gap + 1)) continue;
      const a = i + di, bb = j + dj;
      if (a >= 0 && bb >= 0 && a < n && bb < n && on[bb * n + a]) { hit = true; break; }
    }
    if (hit) out.push(i - r, j - r);
  }
  return out;
}

function boxBlur(a, W, H, r) {
  if (r < 1) return a;
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[y * W + Math.max(0, Math.min(W - 1, x))];
    for (let x = 0; x < W; x++) {
      tmp[y * W + x] = s / (2 * r + 1);
      s += a[y * W + Math.min(W - 1, x + r + 1)] - a[y * W + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.max(0, Math.min(H - 1, y)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = s / (2 * r + 1);
      s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

const scale = (c, k) => c.map((v) => Math.max(0, Math.min(1, v * k)));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/**
 * A real photo needs a background the objects contrast with (the capture
 * guidance says so); a color too near it is darkened until it does, as a
 * person would pick a different background.
 */
function contrasting(col, bg) {
  const lab = (c) => rgbToOKLab(c[0], c[1], c[2]);
  let c = col;
  for (let i = 0; i < 6 && deltaE(lab(c), lab(bg)) < 30; i++) c = scale(c, 0.6);
  return c;
}

function makeObject(kind, rand, bg) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const base = hexToLinear(pick(PALETTES[kind]));
  const rot = rand() * Math.PI * 2;
  const vary = 0.85 + 0.3 * rand();
  const col = contrasting(scale(base, vary), bg);
  if (kind === 'button') {
    const r = 7 + rand() * 11, holes = 2 + Math.floor(rand() * 3);
    const dark = contrasting(scale(col, 0.55), bg), rimC = contrasting(scale(col, 0.8), bg);
    return {
      kind, rot, radius: r, approxArea: Math.PI * r * r,
      inside: (u, v) => u * u + v * v <= r * r,
      color: (u, v) => {
        const d = Math.hypot(u, v);
        if (d > r * 0.82) return rimC;
        for (let k = 0; k < holes; k++) {
          const a = (2 * Math.PI * k) / holes;
          if (Math.hypot(u - 0.22 * r * Math.cos(a), v - 0.22 * r * Math.sin(a)) < 0.09 * r + 0.5) return dark;
        }
        return col;
      },
    };
  }
  if (kind === 'coin') {
    const r = 9 + rand() * 5;
    return {
      kind, rot, radius: r, approxArea: Math.PI * r * r,
      inside: (u, v) => u * u + v * v <= r * r,
      color: (u, v) => {
        const d = Math.hypot(u, v) / r;
        const lit = 0.75 + 0.45 * (1 - Math.abs((u + v) / (r * 1.4)));
        return contrasting(scale(d > 0.88 ? scale(col, 0.75) : col, lit), bg);
      },
    };
  }
  if (kind === 'stick') {
    const L = 25 + rand() * 55, Wd = 2.5 + rand() * 4;
    const grain = 2 + rand() * 3;
    return {
      kind, rot, radius: L + Wd, approxArea: 4 * L * Wd,
      inside: (u, v) => {
        const cu = Math.max(-L, Math.min(L, u));
        return (u - cu) ** 2 + v * v <= Wd * Wd;
      },
      color: (u, v) => scale(col, 0.85 + 0.2 * Math.sin(u / grain + 3 * Math.sin(v))),
    };
  }
  if (kind === 'leaf') {
    const L = 15 + rand() * 25, Wd = L * (0.3 + rand() * 0.2);
    const vein = scale(col, 1.35);
    // a lens: the intersection of two discs of radius rr, centres ±c along v
    const rr = (L * L + Wd * Wd) / (2 * Wd), c = rr - Wd;
    return {
      kind, rot, radius: L, approxArea: 2.6 * L * Wd * 0.62,
      inside: (u, v) => u * u + (v - c) ** 2 <= rr * rr && u * u + (v + c) ** 2 <= rr * rr,
      color: (u, v) => {
        if (Math.abs(v) < 0.5 && Math.abs(u) < L * 0.92) return vein;
        if (Math.abs(Math.abs(v) - 0.5 * Math.abs(u - L * 0.3) * 0.6) < 0.3 && Math.abs(v) < Wd * 0.7) return mix(col, vein, 0.5);
        return scale(col, 0.92 + 0.12 * (u / L));
      },
    };
  }
  if (kind === 'brick') {
    const n = pick([1, 2, 2, 3, 4]), m = pick([1, 2, 2]);
    const pitch = 8;
    const hu = (n * pitch) / 2 - 0.1, hv = (m * pitch) / 2 - 0.1;
    const stud = scale(col, 1.18), edge = contrasting(scale(col, 0.82), bg);
    return {
      kind, rot, radius: Math.hypot(hu, hv), approxArea: 4 * hu * hv,
      inside: (u, v) => Math.abs(u) <= hu && Math.abs(v) <= hv,
      color: (u, v) => {
        if (Math.abs(u) > hu - 0.6 || Math.abs(v) > hv - 0.6) return edge;
        const su = ((u + hu) % pitch) - pitch / 2, sv = ((v + hv) % pitch) - pitch / 2;
        const d = Math.hypot(su, sv);
        if (d < 2.4) return d > 1.9 ? edge : stud;
        return col;
      },
    };
  }
  // pebble
  const r = 8 + rand() * 12;
  const k = [rand(), rand(), rand(), rand()].map((t) => 0.06 + 0.12 * t);
  const ph = [rand(), rand(), rand(), rand()].map((t) => t * Math.PI * 2);
  const ex = 0.7 + rand() * 0.3;
  const spots = rand() * 1000;
  const rad = (a) => r * (1 + k[0] * Math.cos(2 * a + ph[0]) + k[1] * Math.cos(3 * a + ph[1]) + k[2] * Math.cos(5 * a + ph[2]) * 0.5);
  return {
    kind, rot, radius: r * 1.3, approxArea: Math.PI * r * r * ex,
    inside: (u, v) => Math.hypot(u, v / ex) <= rad(Math.atan2(v / ex, u)),
    color: (u, v) => {
      const h = Math.sin(u * 1.7 + spots) * Math.sin(v * 2.1 + spots * 0.7);
      return contrasting(scale(col, h > 0.82 ? 0.7 : h < -0.85 ? 1.25 : 0.95 + 0.1 * (-u - v) / r), bg);
    },
  };
}
