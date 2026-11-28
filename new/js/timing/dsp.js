// js/timing/dsp.js
// Numeric helpers for the timing engine. Pure functions with no DOM access, so the same code runs in the browser and in Node.

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function quantile(values, q) {
  let n = 0;
  for (const v of values) if (isNum(v)) n++;
  if (!n) return NaN;
  const a = new Float64Array(n);
  n = 0;
  for (const v of values) if (isNum(v)) a[n++] = v;
  a.sort();
  const pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

export const median = (values) => quantile(values, 0.5);

export function mean(values) {
  let s = 0, n = 0;
  for (const v of values) if (isNum(v)) { s += v; n++; }
  return n ? s / n : NaN;
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Robust standard deviation: 1.4826 × median absolute deviation. */
export function robustSigma(values) {
  const m = median(values);
  if (!isNum(m)) return NaN;
  const dev = [];
  for (const v of values) if (isNum(v)) dev.push(Math.abs(v - m));
  return 1.4826 * median(dev);
}

// Median of the first m values of buf; sorts that prefix in place (insertion sort, m is small).
function midOf(buf, m) {
  for (let i = 1; i < m; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; }
    buf[j + 1] = v;
  }
  const h = m >> 1;
  return m % 2 ? buf[h] : 0.5 * (buf[h - 1] + buf[h]);
}

/**
 * Hampel-type outlier filter around a robust local line (Theil-Sen) rather than the local median, so spikes are
 * still caught on steep parts of a movement. Samples more than nSigma robust sigmas off the line become NaN.
 */
export function hampel(x, half, nSigma) {
  const n = x.length, out = Float64Array.from(x), W = 2 * half + 1;
  const idx = new Int32Array(W), slopes = new Float64Array((W * (W - 1)) / 2), res = new Float64Array(W);
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    if (!(xi === xi)) continue;
    let m = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (x[j] === x[j]) idx[m++] = j;
    if (m < 5) continue;
    let s = 0;
    for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) slopes[s++] = (x[idx[b]] - x[idx[a]]) / (idx[b] - idx[a]);
    const slope = midOf(slopes, s);
    for (let k = 0; k < m; k++) res[k] = x[idx[k]] - slope * (idx[k] - i);
    const level = midOf(res, m);
    for (let k = 0; k < m; k++) res[k] = Math.abs(res[k] - level);
    const sd = 1.4826 * midOf(res, m);
    if (sd > 0 && Math.abs(xi - level) > nSigma * sd) out[i] = NaN;
  }
  return out;
}

/**
 * Linear resampling of irregular samples (t, x) onto the grid t0 + i/fs, i = 0..n-1.
 * NaN samples are skipped; holes longer than maxGap seconds stay NaN.
 */
export function resampleUniform(t, x, t0, fs, n, maxGap) {
  const tf = [], xf = [];
  for (let i = 0; i < t.length; i++) if (isNum(t[i]) && isNum(x[i])) { tf.push(t[i]); xf.push(x[i]); }
  const out = new Float64Array(n).fill(NaN);
  if (tf.length < 2) return out;
  const edge = 0.5 / fs, last = tf.length - 1;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = t0 + i / fs;
    if (ti < tf[0] - edge || ti > tf[last] + edge) continue;
    while (j < last - 1 && tf[j + 1] < ti) j++;
    const ta = tf[j], tb = tf[j + 1];
    if (ti <= ta) out[i] = xf[j];
    else if (ti >= tb) out[i] = xf[j + 1];
    else if (tb - ta <= maxGap) out[i] = xf[j] + (xf[j + 1] - xf[j]) * (ti - ta) / (tb - ta);
  }
  return out;
}

/** 2nd-order Butterworth low-pass (bilinear transform with pre-warping). */
export function butter2Lowpass(fc, fs) {
  const K = Math.tan(Math.PI * Math.min(fc, 0.45 * fs) / fs);
  const K2 = K * K, norm = 1 / (1 + Math.SQRT2 * K + K2);
  const b0 = K2 * norm;
  return { b: [b0, 2 * b0, b0], a: [1, 2 * (K2 - 1) * norm, (1 - Math.SQRT2 * K + K2) * norm] };
}

// Direct form II transposed, started in steady state at x[0] (the filter has unit DC gain).
function lfilter({ b, a }, x) {
  const y = new Float64Array(x.length);
  let z1 = (1 - b[0]) * x[0], z2 = (b[2] - a[2]) * x[0];
  for (let i = 0; i < x.length; i++) {
    const xi = x[i], yi = b[0] * xi + z1;
    z1 = b[1] * xi - a[1] * yi + z2;
    z2 = b[2] * xi - a[2] * yi;
    y[i] = yi;
  }
  return y;
}

function filtfiltRun(coef, r, padlen) {
  const m = r.length, p = Math.min(padlen, m - 1);
  const ext = new Float64Array(m + 2 * p);
  for (let i = 0; i < p; i++) ext[i] = 2 * r[0] - r[p - i];
  ext.set(r, p);
  for (let i = 0; i < p; i++) ext[p + m + i] = 2 * r[m - 1] - r[m - 2 - i];
  const y = lfilter(coef, lfilter(coef, ext).reverse()).reverse();
  return y.subarray(p, p + m);
}

/** Zero-phase (forward-backward) filtering of every finite run; NaN samples stay NaN. */
export function filtfilt(coef, x, padlen) {
  const out = new Float64Array(x.length).fill(NaN);
  for (let i = 0; i < x.length;) {
    if (!isNum(x[i])) { i++; continue; }
    let j = i;
    while (j < x.length && isNum(x[j])) j++;
    if (j - i >= 2) out.set(filtfiltRun(coef, x.subarray(i, j), padlen), i);
    else out[i] = x[i];
    i = j;
  }
  return out;
}

/** Centred moving mean and variance over ±half samples, ignoring NaN. */
export function movingMeanVar(x, half) {
  const n = x.length;
  const s1 = new Float64Array(n + 1), s2 = new Float64Array(n + 1), cnt = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = x[i], ok = isNum(v);
    s1[i + 1] = s1[i] + (ok ? v : 0);
    s2[i + 1] = s2[i] + (ok ? v * v : 0);
    cnt[i + 1] = cnt[i] + (ok ? 1 : 0);
  }
  const mu = new Float64Array(n).fill(NaN), va = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1), k = cnt[b] - cnt[a];
    if (k < 2) continue;
    const m = (s1[b] - s1[a]) / k;
    mu[i] = m;
    va[i] = Math.max(0, (s2[b] - s2[a]) / k - m * m);
  }
  return { mean: mu, variance: va };
}

export const nextPow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

/** In-place iterative radix-2 FFT; the length must be a power of two. */
export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr0 = Math.cos(ang), wi0 = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const vr = re[b] * wr - im[b] * wi, vi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const t = wr * wr0 - wi * wi0;
        wi = wr * wi0 + wi * wr0;
        wr = t;
      }
    }
  }
}

/** Offset (−0.5..0.5) of the extremum of the parabola through (−1, a), (0, b), (1, c). */
export function parabolicOffset(a, b, c) {
  const den = a - 2 * b + c;
  if (!isNum(den) || den === 0) return 0;
  const off = 0.5 * (a - c) / den;
  return isNum(off) ? clamp(off, -0.5, 0.5) : 0;
}

/** Catmull-Rom interpolation of x at a fractional index; NaN when a needed sample is missing. */
export function sampleCubic(x, pos) {
  const n = x.length, i = Math.floor(pos);
  if (i < 0 || i > n - 1) return NaN;
  if (i === n - 1) return pos === i ? x[i] : NaN;
  const u = pos - i, p1 = x[i], p2 = x[i + 1];
  const p0 = i > 0 ? x[i - 1] : 2 * p1 - p2;
  const p3 = i + 2 < n ? x[i + 2] : 2 * p2 - p1;
  return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)));
}

/** Golden-section search for a minimum of f on [a, b]; NaN counts as +Infinity. */
export function goldenMin(f, a, b, tol = 1e-3) {
  const g = (Math.sqrt(5) - 1) / 2;
  const F = (x) => { const v = f(x); return isNum(v) ? v : Infinity; };
  let c = b - g * (b - a), d = a + g * (b - a), fc = F(c), fd = F(d);
  while (b - a > tol) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = F(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = F(d); }
  }
  const x = 0.5 * (a + b);
  return { x, f: F(x) };
}

export function goldenMax(f, a, b, tol) {
  const r = goldenMin((x) => -f(x), a, b, tol);
  return { x: r.x, f: -r.f };
}

/** Least-squares line y = a + b·x, with the standard error of the slope. */
export function linfit(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx; sxx += dx * dx; sxy += dx * (ys[i] - my); }
  if (sxx === 0) return null;
  const b = sxy / sxx, a = my - b * mx;
  let ss = 0;
  for (let i = 0; i < n; i++) { const r = ys[i] - a - b * xs[i]; ss += r * r; }
  const resStd = n > 2 ? Math.sqrt(ss / (n - 2)) : NaN;
  return { a, b, se: resStd / Math.sqrt(sxx), resStd, n };
}

const T975 = [NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145,
  2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];

/** Two-sided 95 % Student-t critical value. */
export const tCrit975 = (dof) => (!(dof >= 1) ? NaN : dof <= 30 ? T975[Math.floor(dof)] : 1.96 + 2.4 / dof);
