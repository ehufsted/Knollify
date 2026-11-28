// Fitting the target to what the objects can make.

import { section, check, num, makeRGBA, synthItems, mkRand } from './runner.js';
import { fitProfile, applyFit } from '../src/core/fit.js';
import { hexToLinear, rgbToOKLab, LINEAR_LUT } from '../src/core/color.js';

const labOf = (rgba, p) => rgbToOKLab(LINEAR_LUT[rgba.data[4 * p]], LINEAR_LUT[rgba.data[4 * p + 1]], LINEAR_LUT[rgba.data[4 * p + 2]]);

export function run() {
  section('core.fit', 'A picture flatter than the objects can show is stretched, in a straight line, onto exactly their range; a full-range picture is left alone; light-to-dark order is kept; strength 0 changes nothing; colors are only ever made less saturated.');
  const { items } = synthItems();
  const prof = fitProfile(items, hexToLinear('#f0ede4'));
  // a light picture with a full range of tones (and some strong color)
  const rand = mkRand(5);
  const tgt = makeRGBA(120, 80, (x, y) => {
    const v = 120 + 130 * (x / 119) * (0.6 + 0.4 * rand());
    return y < 20 ? [230, 60 + x, 40] : [v, v * 0.97, v * 0.92];
  });
  const fitted = applyFit(tgt, prof, { mode: 'tone', strength: 1 });
  const n = 120 * 80;
  const sorted = (img) => Float32Array.from({ length: n }, (_, p) => labOf(img, p)[0]).sort();
  const Ls = sorted(fitted);
  const lo = Ls[Math.round(0.02 * (n - 1))], hi = Ls[Math.round(0.98 * (n - 1))];
  check('the fitted target spans what the objects and canvas can show (2nd/98th percentiles within 0.01)',
    Math.abs(lo - prof.Lmin) < 0.01 && Math.abs(hi - prof.Lmax) < 0.01 && prof.Lmin < prof.Lmax,
    `fitted ${num(lo, 3)}..${num(hi, 3)}, achievable ${num(prof.Lmin, 3)}..${num(prof.Lmax, 3)} OKLab L`);
  // linear: equal steps in stay equal steps out (no posterizing, no stretched noise)
  const L0 = sorted(tgt);
  const k = (hi - lo) / (L0[Math.round(0.98 * (n - 1))] - L0[Math.round(0.02 * (n - 1))]);
  let worstLin = 0;
  for (let p = 0; p < n; p += 13) {
    const a0 = labOf(tgt, p)[0], a1 = labOf(fitted, p)[0];
    const want = lo + (a0 - L0[Math.round(0.02 * (n - 1))]) * k;
    if (want > 0.02 && want < 0.98) worstLin = Math.max(worstLin, Math.abs(a1 - Math.max(0, Math.min(1, want))));
  }
  check('the tone curve is a straight line', worstLin < 0.01, `largest departure ${num(worstLin, 4)} OKLab L`);

  // a full-range picture (wider than the objects can show) is left alone
  const wide = makeRGBA(120, 80, (x) => { const v = 10 + 240 * (x / 119); return [v, v, v]; });
  const wf = applyFit(wide, prof, { mode: 'tone', strength: 1 });
  const W0 = sorted(wide), W1 = sorted(wf);
  const spread = (S) => S[Math.round(0.9 * (n - 1))] - S[Math.round(0.1 * (n - 1))];
  check('a full-range picture is left exactly as it is (never squashed)', wf === wide && Math.abs(spread(W1) - spread(W0)) < 1e-9,
    `middle 80% spread ${num(spread(W0), 3)} -> ${num(spread(W1), 3)} OKLab L`);

  let flips = 0;
  for (let t = 0; t < 4000; t++) {
    const a = Math.floor(rand() * n), b = Math.floor(rand() * n);
    const la = labOf(tgt, a)[0], lb = labOf(tgt, b)[0];
    const fa = labOf(fitted, a)[0], fb = labOf(fitted, b)[0];
    if (la < lb - 1e-3 && fa > fb + 2 / 255) flips++;
  }
  check('light-to-dark order is kept', flips === 0, `${flips} of 4000 pairs reversed`);

  const same = applyFit(tgt, prof, { mode: 'tone', strength: 0 });
  check('strength 0 leaves the target exactly as it was', same === tgt);

  const col = applyFit(tgt, prof, { mode: 'color', strength: 1 });
  let more = 0;
  for (let p = 0; p < n; p += 7) {
    const c0 = Math.hypot(...labOf(tgt, p).slice(1)), c1 = Math.hypot(...labOf(col, p).slice(1));
    if (c1 > c0 + 0.01) more++;
  }
  const red0 = Math.hypot(...labOf(tgt, 5).slice(1)), red1 = Math.hypot(...labOf(col, 5).slice(1));
  check('tones and colors: nothing gains saturation, and a red the objects cannot reach is toned down', more === 0 && red1 < red0 * 0.95,
    `red chroma ${num(red0, 3)} -> ${num(red1, 3)}; objects reach ${num(prof.chroma95, 3)} (95th percentile)`);
}
