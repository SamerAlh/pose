// js/timing/period.js
// Period estimation. The main estimate is a multichannel similarity (YIN-style squared difference between the
// signal and itself shifted by a lag); a harmonic spectrum is an independent cross-check; nested periods are
// searched for inside the main cycle.

import { isNum, nextPow2, fftInPlace, goldenMax, parabolicOffset } from './dsp.js';

/** Per-channel mean squared difference d(τ) = mean_t (x(t) − x(t+τ))², τ = 0..tauMax, skipping NaN pairs. */
export function lagProfiles(X, tauMax) {
  return X.map((x) => lagProfile(x, x, 0, tauMax));
}

function lagProfile(x, y, tauLo, tauHi) {
  const n = x.length, d = new Float64Array(tauHi + 1).fill(NaN);
  if (tauLo === 0) d[0] = 0;
  for (let tau = Math.max(1, tauLo); tau <= tauHi; tau++) {
    let s = 0, k = 0;
    for (let i = 0, j = tau; j < n; i++, j++) {
      const a = x[i], b = y[j];
      if (a === a && b === b) { const e = a - b; s += e * e; k++; }
    }
    if (k >= 8) d[tau] = s / k;
  }
  return d;
}

/** S(τ) = 1 − Σw·d(τ) / (2·Σw·var): 1 = exact repeat, 0 = unrelated, −1 = opposite phase. */
export function similarity(D, variances, w) {
  const L = D[0].length, S = new Float64Array(L).fill(NaN);
  for (let k = 0; k < L; k++) {
    let num = 0, den = 0;
    for (let c = 0; c < D.length; c++) {
      const d = D[c][k];
      if (w[c] > 0 && isNum(d) && variances[c] > 0) { num += w[c] * d; den += w[c] * variances[c]; }
    }
    if (den > 0) S[k] = 1 - num / (2 * den);
  }
  return S;
}

/** Local maxima of S within [lo, hi] that rise at least minProm above the dip before them. */
export function similarityPeaks(S, lo, hi, minProm) {
  const peaks = [];
  let dip = Infinity;
  for (let k = 1; k < S.length - 1; k++) {
    const v = S[k];
    if (!isNum(v)) continue;
    if (v < dip) dip = v;
    if (k < lo || k > hi) continue;
    if (v >= S[k - 1] && v > S[k + 1] && v - dip >= minProm) {
      peaks.push({ lag: k, value: v, prom: v - dip });
      dip = v;
    }
  }
  return peaks;
}

/**
 * The full cycle: the shortest lag that repeats almost as well as the best one.
 * Multiples of the cycle repeat too, so preferring the shortest avoids reporting 2× or 3× the period.
 */
export function pickRepeatLag(S, lo, hi, { delta, minProm, minSimilarity }) {
  const peaks = similarityPeaks(S, lo, hi, minProm).filter((p) => p.value >= minSimilarity);
  if (!peaks.length) return null;
  const top = Math.max(...peaks.map((p) => p.value));
  const p = peaks.find((q) => q.value >= top - delta);
  return { lag: p.lag + parabolicOffset(S[p.lag - 1], S[p.lag], S[p.lag + 1]), value: p.value, top, peaks };
}

// Highest local maximum of S between lags a and b, with its rise above the dip since half its lag.
function bestPeakIn(S, a, b) {
  let best = null;
  for (let k = Math.max(1, Math.ceil(a)); k <= Math.min(S.length - 2, Math.floor(b)); k++) {
    const v = S[k];
    if (isNum(v) && v >= S[k - 1] && v > S[k + 1] && (!best || v > best.value)) best = { lag: k, value: v };
  }
  if (!best) return null;
  let dip = Infinity;
  for (let k = Math.floor(best.lag / 2); k < best.lag; k++) if (isNum(S[k]) && S[k] < dip) dip = S[k];
  best.prom = best.value - dip;
  best.lag += parabolicOffset(S[best.lag - 1], S[best.lag], S[best.lag + 1]);
  return best;
}

/**
 * Independent cross-check from the spectrum: harmonic summation with sub-harmonic suppression
 * (power at h·F minus power between harmonics), refined on the continuous harmonic sum.
 */
export function spectralPeriod(X, w, fs, pMin, pMax, nHarm = 5) {
  const n = X[0].length;
  if (n < 16) return null;
  const nfft = Math.min(1 << 17, nextPow2(8 * n)), half = nfft >> 1;
  const P = new Float64Array(half + 1), re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let c = 0; c < X.length; c++) {
    if (!(w[c] > 0)) continue;
    const x = X[c];
    let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (let i = 0; i < n; i++) if (isNum(x[i])) { sx += i; sy += x[i]; sxx += i * i; sxy += i * x[i]; m++; }
    if (m < 8) continue;
    const den = m * sxx - sx * sx, b = den ? (m * sxy - sx * sy) / den : 0, a = (sy - b * sx) / m;
    re.fill(0); im.fill(0);
    for (let i = 0; i < n; i++) {
      const v = isNum(x[i]) ? x[i] - (a + b * i) : 0;
      re[i] = v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
    }
    fftInPlace(re, im);
    for (let k = 0; k <= half; k++) P[k] += w[c] * (re[k] * re[k] + im[k] * im[k]);
  }
  const df = fs / nfft;
  const at = (f) => {
    const u = f / df, i = Math.floor(u);
    if (i < 0 || i + 1 > half) return 0;
    return P[i] + (P[i + 1] - P[i]) * (u - i);
  };
  const score = (F) => {
    let s = 0, g = 1;
    for (let h = 1; h <= nHarm && h * F < fs / 2; h++, g *= 0.84) s += g * (at(h * F) - at((h - 0.5) * F));
    return s;
  };
  const k0 = Math.max(1, Math.ceil(1 / pMax / df)), k1 = Math.min(half - 1, Math.floor(1 / pMin / df));
  if (k1 <= k0) return null;
  let bestK = -1, best = -Infinity;
  for (let k = k0; k <= k1; k++) {
    const s = score(k * df);
    if (s > best) { best = s; bestK = k; }
  }
  if (bestK < 0 || !(best > 0)) return null;
  const harmonicSum = (F) => {
    let s = 0, g = 1;
    for (let h = 1; h <= nHarm && h * F < fs / 2; h++, g *= 0.84) s += g * at(h * F);
    return s;
  };
  const F = goldenMax(harmonicSum, (bestK - 1) * df, (bestK + 1) * df, df * 1e-4).x;
  return { period: 1 / F, score: best };
}

// Similarity between each channel and its left/right partner shifted by τ (reveals alternating sides).
function mirrorSimilarityPeak(X, w, variances, map, a, b) {
  const lo = Math.max(1, Math.floor(a) - 1), hi = Math.ceil(b) + 1;
  const SM = new Float64Array(hi + 2).fill(NaN);
  const profiles = X.map((x, c) => (w[c] > 0 ? lagProfile(x, X[map[c]], lo, hi + 1) : null));
  for (let tau = lo; tau <= hi + 1; tau++) {
    let num = 0, den = 0;
    for (let c = 0; c < X.length; c++) {
      const d = profiles[c]?.[tau];
      if (isNum(d)) { num += w[c] * d; den += w[c] * variances[c]; }
    }
    if (den > 0) SM[tau] = 1 - num / (2 * den);
  }
  return bestPeakIn(SM, a, b);
}

/**
 * Nested periods inside a cycle of `lag` samples:
 *  - 'alternating': the half cycle is the mirror image (left/right swapped), e.g. alternating lunges
 *  - 'repeat': the whole body repeats m times per cycle with some difference, e.g. a double bounce
 *  - 'channels': some channels cycle m times per cycle, e.g. two arm pumps per squat
 */
export function nestedPeriods({ X, D, S, variances, w, names, mirror, lag, tauMin }) {
  const found = [];
  for (let m = 2; m <= 4 && !found.length; m++) {
    const l = lag / m;
    if (l < tauMin) break;
    const plain = bestPeakIn(S, 0.85 * l, 1.15 * l);
    if (m === 2 && mirror) {
      const mp = mirrorSimilarityPeak(X, w, variances, mirror, 0.85 * l, 1.15 * l);
      const ref = plain?.value ?? S[Math.round(l)];
      if (mp && mp.value >= 0.6 && (!isNum(ref) || mp.value - ref >= 0.15)) {
        found.push({ type: 'alternating', m, lag: mp.lag, strength: mp.value });
        break;
      }
    }
    if (plain && plain.value >= 0.5 && plain.prom >= 0.25) found.push({ type: 'repeat', m, lag: plain.lag, strength: plain.value });
  }
  if (found.length) return found;

  const vmax = Math.max(...variances.filter((v, c) => w[c] > 0));
  const byM = new Map();
  X.forEach((_, c) => {
    if (!(w[c] > 0) || variances[c] < 0.05 * vmax) return;
    const Sc = Float64Array.from(D[c], (d) => (isNum(d) ? 1 - d / (2 * variances[c]) : NaN));
    const full = Sc[Math.round(lag)];
    for (let m = 2; m <= 4; m++) {
      const l = lag / m;
      if (l < tauMin) break;
      const p = bestPeakIn(Sc, 0.85 * l, 1.15 * l);
      if (p && p.value >= 0.6 && p.prom >= 0.3 && (!isNum(full) || p.value >= full - 0.1)) {
        if (!byM.has(m)) byM.set(m, []);
        byM.get(m).push(names[c]);
        break;
      }
    }
  });
  for (const [m, channels] of byM) found.push({ type: 'channels', m, lag: lag / m, channels });
  return found;
}
