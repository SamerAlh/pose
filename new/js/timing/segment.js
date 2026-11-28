// js/timing/segment.js
// Sets, cycle anchors and rep phases. Cycles are located by matching a template of the steepest stretch of the
// movement against all channels at once (a multichannel matched filter), then refined to a fraction of a frame.

import { isNum, quantile, median, mean, robustSigma, movingMeanVar, sampleCubic, goldenMin, linfit, tCrit975 } from './dsp.js';

/** Active sets from the windowed movement variance, with hysteresis; short pauses merge, short bursts drop. */
export function findSets(X, fs, noiseVar, o) {
  const n = X[0].length, half = Math.max(1, Math.round(o.setWindow * fs / 2));
  const act = new Float64Array(n);
  for (const x of X) {
    const { variance } = movingMeanVar(x, half);
    for (let i = 0; i < n; i++) if (isNum(variance[i])) act[i] += variance[i];
  }
  const hi = quantile(act, 0.95);
  if (!(hi > 6 * noiseVar)) return [];
  const on = Math.max(3 * noiseVar, 0.15 * hi), off = Math.max(1.5 * noiseVar, 0.06 * hi);
  const runs = [];
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (start < 0 && act[i] >= on) start = i;
    else if (start >= 0 && act[i] < off) { runs.push([start, i]); start = -1; }
  }
  if (start >= 0) runs.push([start, n]);
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < o.minRest * fs) last[1] = r[1];
    else merged.push([...r]);
  }
  // widen by half a window so the first and last reps are complete and some rest is included
  return merged
    .filter(([a, b]) => b - a >= o.minSet * fs)
    .map(([a, b]) => [Math.max(0, a - half), Math.min(n, b + half)]);
}

// Mean-removed window of every channel around fractional index p (NaN rows where the window touches a gap).
// The window means are kept in `.level` (same units as X).
function windowAt(X, p, h) {
  const level = new Float64Array(X.length);
  const rows = X.map((x, c) => {
    const r = new Float64Array(2 * h + 1);
    let s = 0;
    for (let k = 0; k < r.length; k++) { const v = sampleCubic(x, p - h + k); r[k] = v; s += v; }
    const m = s / r.length;
    for (let k = 0; k < r.length; k++) r[k] -= m;
    level[c] = m;
    return r;
  });
  rows.level = level;
  return rows;
}

function averageTemplate(X, pos, h) {
  const L = 2 * h + 1, sum = X.map(() => new Float64Array(L)), lev = new Float64Array(X.length), cnt = new Float64Array(X.length);
  for (const p of pos) {
    const win = windowAt(X, p, h);
    win.forEach((r, c) => {
      if (!isNum(r[0])) return;
      for (let k = 0; k < L; k++) sum[c][k] += r[k];
      lev[c] += win.level[c];
      cnt[c]++;
    });
  }
  const rows = sum.map((r, c) => (cnt[c] ? r.map((v) => v / cnt[c]) : r.fill(NaN)));
  rows.level = lev.map((v, c) => (cnt[c] ? v / cnt[c] : NaN));
  return rows;
}

const templateEnergy = (w, tpl) => tpl.reduce((acc, r, c) => (w[c] > 0 && isNum(r[0]) ? acc + w[c] * r.reduce((s, v) => s + v * v, 0) : acc), 0);

// Mean-removed comparison of one channel window with the template over the samples that exist
// (a short pose dropout inside a rep then costs precision, not the rep).
function channelFit(get, r, L, minValid) {
  let sx = 0, sr = 0, k = 0;
  for (let j = 0; j < L; j++) { const v = get(j); if (v === v) { sx += v; sr += r[j]; k++; } }
  if (k < minValid) return null;
  const mx = sx / k, mr = sr / k;
  let xx = 0, xr = 0, rr = 0;
  for (let j = 0; j < L; j++) {
    const v = get(j);
    if (v !== v) continue;
    const a = v - mx, b = r[j] - mr;
    xx += a * a; xr += a * b; rr += b * b;
  }
  return { xx, xr, rr, k };
}

// Normalised mismatch between the template and the signal centred at each integer index (0 = identical).
function matchProfile(X, w, tpl, h) {
  const n = X[0].length, L = 2 * h + 1, D = new Float64Array(n).fill(NaN), minValid = Math.ceil(0.4 * L);
  const full = templateEnergy(w, tpl);
  for (let i = h; i < n - h; i++) {
    let num = 0, den = 0;
    for (let c = 0; c < X.length; c++) {
      const r = tpl[c];
      if (!(w[c] > 0) || !isNum(r[0])) continue;
      const x = X[c], f = channelFit((j) => x[i - h + j], r, L, minValid);
      if (!f) continue;
      num += w[c] * (f.xx - 2 * f.xr + f.rr);
      den += w[c] * f.rr;
    }
    if (den > 0.3 * full) D[i] = num / den;
  }
  return D;
}

/**
 * Template residual at a grid position with one common gain (so a smaller rep is not penalised):
 * R = Σw·x² − (Σw·x·r)² / Σw·r² over mean-removed windows. Used for coarse scans.
 */
function residualAt(X, w, tpl, h, p) {
  const L = 2 * h + 1, minValid = Math.ceil(0.4 * L);
  let sxx = 0, sxr = 0, srr = 0;
  for (let c = 0; c < X.length; c++) {
    const r = tpl[c];
    if (!(w[c] > 0) || !isNum(r[0])) continue;
    const x = X[c], f = channelFit((j) => sampleCubic(x, p - h + j), r, L, minValid);
    if (!f) continue;
    sxx += w[c] * f.xx; sxr += w[c] * f.xr; srr += w[c] * f.rr;
  }
  if (!(srr > 0.3 * templateEnergy(w, tpl)) || !(sxx > 0)) return null;
  const g = sxr / srr;
  return { R: sxx - g * sxr, g, unexplained: 1 - (g * sxr) / sxx };
}

/**
 * Sub-frame timing on the original frames: the smooth template is shifted in time and compared with the raw,
 * outlier-cleaned samples at their own timestamps, over a fixed set of frames. Nothing is interpolated or
 * gap-filled on the data side, so missing frames and uneven frame times cannot bias the timing.
 *
 * Each channel may sit at a slightly different baseline in each rep. On a steep stretch a shift looks almost like
 * a constant offset, so freely removing the offset discards most of the timing information; instead the offset is
 * a ridge parameter whose spread `off[c]` is measured from the reps (stable baselines → near-optimal precision,
 * drifting baselines → the robust free-offset behaviour).
 *
 * Positions are grid indices of the set (time = t0 + p / fs); templates have half-width H ≥ h + span and carry
 * their absolute level per channel in `.abs`; `noise` is each channel's raw noise σ.
 */
export function frameMatcher(frames, w, noise, fs, t0) {
  const { t, x } = frames, n = t.length;
  const lowerBound = (v) => {
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < v) lo = m + 1; else hi = m; }
    return lo;
  };
  const toTime = (p) => t0 + p / fs;

  // frames inside ±h of tau0 with a value, per channel; null when too little of the movement is visible
  function frameSet(tpl, h, tau0) {
    const i0 = lowerBound(tau0 - h / fs), i1 = lowerBound(tau0 + h / fs + 1e-9);
    let seen = 0, all = 0;
    const use = x.map((xc, c) => {
      if (!(w[c] > 0) || !isNum(tpl[c][0])) return null;
      all += w[c];
      const idx = [];
      for (let i = i0; i < i1; i++) if (xc[i] === xc[i]) idx.push(i);
      if (idx.length < Math.max(4, 0.6 * (i1 - i0))) return null;
      seen += w[c];
      return idx;
    });
    return seen >= 0.5 * all ? use : null;
  }

  // Per channel y = x − template level, r = shifted template; offset o ~ N(0, off²) and a common gain g are
  // eliminated in closed form: with a = 1 / (K + noise²/off²), R = A − B²/C where
  // A = Σw(Σy² − a(Σy)²), B = Σw(Σyr − aΣyΣr), C = Σw(Σr² − a(Σr)²). off = ∞ gives plain mean removal.
  function residual(tpl, H, use, tau, off) {
    let A = 0, B = 0, C = 0, dof = 0;
    for (let c = 0; c < x.length; c++) {
      const idx = use[c];
      if (!idx) continue;
      const xc = x[c], r = tpl[c], base = tpl.abs[c], K = idx.length;
      const a = 1 / (K + (off ? (noise[c] / off[c]) ** 2 : 0));
      let sy = 0, sr = 0, syy = 0, syr = 0, srr = 0;
      for (const i of idx) {
        const y = xc[i] - base, rv = sampleCubic(r, H + (t[i] - tau) * fs);
        sy += y; sr += rv; syy += y * y; syr += y * rv; srr += rv * rv;
      }
      if (sr !== sr) return null;
      A += w[c] * (syy - a * sy * sy);
      B += w[c] * (syr - a * sy * sr);
      C += w[c] * (srr - a * sr * sr);
      dof += K - K * a;
    }
    if (!(C > 0) || !(A > 0)) return null;
    return { R: A - (B * B) / C, g: B / C, dof: dof - 1 };
  }

  // The baseline prior assumes a rep of about the template's size; a rep of clearly different amplitude
  // (e.g. a half-depth rep) sits at a different level, so it is timed with free offsets instead.
  const offFor = (tpl, H, use, tau, off) => {
    if (!off) return null;
    const free = residual(tpl, H, use, tau, null);
    return free && Math.abs(free.g - 1) <= 0.2 ? off : null;
  };

  return {
    // Spread of the per-rep channel baselines around the template level, net of noise (∞ = not measurable).
    baselineSpread(tpl, H, h, pos) {
      const per = x.map(() => []), sizes = x.map(() => []);
      for (const p of pos) {
        const tau = toTime(p), use = frameSet(tpl, h, tau);
        if (!use) continue;
        const free = residual(tpl, H, use, tau, null);
        if (!free || Math.abs(free.g - 1) > 0.2) continue;
        use.forEach((idx, c) => {
          if (!idx) return;
          let sy = 0, sr = 0, syr = 0, srr = 0;
          for (const i of idx) {
            const y = x[c][i] - tpl.abs[c], rv = sampleCubic(tpl[c], H + (t[i] - tau) * fs);
            sy += y; sr += rv; syr += y * rv; srr += rv * rv;
          }
          const K = idx.length, my = sy / K, mr = sr / K, den = srr - K * mr * mr;
          const g = den > 0 ? (syr - K * my * mr) / den : 1;
          per[c].push(my - g * mr);
          sizes[c].push(K);
        });
      }
      return per.map((o, c) => {
        if (o.length < 3) return Infinity;
        const s = robustSigma(o), K = median(sizes[c]);
        return Math.sqrt(Math.max(s * s - noise[c] ** 2 / K, (0.05 * noise[c]) ** 2));
      });
    },
    refine(tpl, H, h, off, p, span) {
      const tau0 = toTime(p), use = frameSet(tpl, h, tau0);
      if (!use) return p;
      const o = offFor(tpl, H, use, tau0, off);
      const r = goldenMin((tau) => residual(tpl, H, use, tau, o)?.R, tau0 - span / fs, tau0 + span / fs, 1e-5);
      return isNum(r.f) ? (r.x - t0) * fs : p;
    },
    // Timing σ (in samples) from the curvature of the residual, var ≈ calib · (R / dof) / curvature, and the rep's
    // amplitude relative to the template. Frames lost inside the window lower the curvature, so a partly seen rep
    // gets a larger σ (NaN = too little seen).
    evaluate(tpl, H, h, off, p, calib) {
      const tau = toTime(p), use = frameSet(tpl, h, tau), e = 0.3 / fs;
      if (!use) return { sigma: NaN, gain: NaN };
      const o = offFor(tpl, H, use, tau, off);
      const r0 = residual(tpl, H, use, tau, o), rp = residual(tpl, H, use, tau + e, o), rm = residual(tpl, H, use, tau - e, o);
      if (!r0 || !rp || !rm) return { sigma: NaN, gain: r0?.g ?? NaN };
      const curv = (rp.R + rm.R - 2 * r0.R) / (2 * e * e);
      return { sigma: curv > 0 && r0.dof > 0 ? Math.sqrt(calib * (r0.R / r0.dof) / curv) * fs : NaN, gain: r0.g };
    },
  };
}

/** Weighted RMS joint speed per sample, in input units per sample. */
export function speedProfile(X, w) {
  const n = X[0].length, sp = new Float64Array(n).fill(NaN);
  for (let i = 1; i < n - 1; i++) {
    let acc = 0, ws = 0;
    for (let c = 0; c < X.length; c++) {
      const d = X[c][i + 1] - X[c][i - 1];
      if (w[c] > 0 && d === d) { acc += w[c] * d * d; ws += w[c]; }
    }
    if (ws > 0) sp[i] = Math.sqrt(acc / ws) / 2;
  }
  return sp;
}

/**
 * Reference window: the fastest movement of the middle cycle, extended while the speed stays above
 * refSpeed × its peak. Holds are left out, so pauses of varying length cannot pull the timing.
 */
function referenceWindow(X, w, lag, o) {
  const n = X[0].length, sp = speedProfile(X, w);
  const hMin = Math.max(2, Math.round(0.1 * lag)), hMax = Math.max(hMin, Math.round(0.25 * lag));
  // filter transients next to missing data look like fast movement: keep the reference away from gaps
  const guard = Math.max(3, Math.round(0.1 * lag));
  let lastGap = -Infinity;
  for (let i = 0; i < n; i++) {
    if (X.some((x, c) => w[c] > 0 && !(x[i] === x[i]))) lastGap = i;
    if (i - lastGap <= guard) sp[i] = NaN;
  }
  lastGap = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    if (X.some((x, c) => w[c] > 0 && !(x[i] === x[i]))) lastGap = i;
    if (lastGap - i <= guard) sp[i] = NaN;
  }
  const complete = (center, h) => {
    let ok = 0, all = 0;
    X.forEach((x, c) => {
      if (!(w[c] > 0)) return;
      all += w[c];
      let full = true;
      for (let k = center - h; k <= center + h && full; k++) full = x[k] === x[k];
      if (full) ok += w[c];
    });
    return ok >= 0.8 * all;
  };
  // the middle cycle first, then cycles further out, until a rep with complete data is found
  const mid = n >> 1;
  for (let ring = 0; ring * lag < n; ring++) {
    for (const dir of ring ? [-1, 1] : [0]) {
      const c0 = mid + dir * ring * lag;
      let p = -1;
      for (let i = Math.max(1 + hMin, Math.round(c0 - lag / 2)); i <= Math.min(n - 2 - hMin, Math.round(c0 + lag / 2)); i++) {
        if (isNum(sp[i]) && (p < 0 || sp[i] > sp[p])) p = i;
      }
      if (p < 0) continue;
      const thr = o.refSpeed * sp[p];
      let l = p, r = p;
      while (l > 1 && sp[l - 1] >= thr && p - l < hMax) l--;
      while (r < n - 2 && sp[r + 1] >= thr && r - p < hMax) r++;
      const h = Math.min(hMax, Math.max(hMin, Math.round((r - l) / 2)));
      const center = Math.min(n - 1 - h, Math.max(h, Math.round((l + r) / 2)));
      if (complete(center, h)) return { center, h };
    }
  }
  return null;
}

/**
 * One anchor per cycle from the template-mismatch profile: start at the best match and walk both ways, taking the
 * next minimum 0.6–1.5 local periods away (1.5–2.6 when a rep was missed), chosen by match quality and tempo
 * regularity but never skipping a comparably good nearer one.
 */
function pickAnchors(D, lag, o) {
  const mins = [];
  for (let i = 1; i < D.length - 1; i++) {
    const v = D[i];
    if (isNum(v) && v <= o.maxMatch && !(D[i - 1] < v) && !(D[i + 1] <= v)) mins.push(i);
  }
  if (!mins.length) return [];
  let seed = mins[0];
  for (const i of mins) if (D[i] < D[seed]) seed = i;
  // Starting tempo from the spacing of matches as good as the seed's (one per 0.3·lag) near the seed: when the
  // tempo changes inside a set the whole-set lag can be a common multiple of the tempos, the local spacing is not.
  // Only near-seed quality counts, so a different sub-movement (a smaller bounce, the other side) is not mistaken
  // for the same rep.
  const strongMax = Math.min(0.5 * o.maxMatch, Math.max(0.08, 3 * D[seed]));
  const strong = [];
  for (const i of [...mins].sort((a, b) => D[a] - D[b])) {
    if (D[i] <= strongMax && strong.every((j) => Math.abs(i - j) > 0.3 * lag)) strong.push(i);
  }
  strong.sort((a, b) => Math.abs(a - seed) - Math.abs(b - seed));
  const near = strong.slice(0, 5).sort((a, b) => a - b);
  const local = median(near.slice(1).map((v, i) => v - near[i]));
  const T0 = isNum(local) && local > 0.3 * lag && local < 0.7 * lag ? local : lag;
  const out = [seed];
  for (const dir of [1, -1]) {
    let cur = seed, T = T0;
    const recent = [];
    for (;;) {
      let next = -1, missed = false;
      for (const [lo, hi, gap] of [[0.6, 1.5, false], [1.5, 2.6, true]]) {
        const cands = mins.filter((i) => { const dt = (i - cur) * dir; return dt >= lo * T && dt <= hi * T; });
        if (!cands.length) continue;
        // best by match quality and tempo, but never skip a comparably good nearer rep (sudden tempo changes)
        const cost = (i) => { const r = Math.log(Math.abs(i - cur) / (gap ? 2 * T : T)); return D[i] + o.tempoPenalty * r * r; };
        const best = cands.reduce((a, b) => (cost(b) < cost(a) ? b : a));
        const ok = Math.max(1.5 * D[best], D[best] + 0.05);
        next = cands.filter((i) => D[i] <= ok).reduce((a, b) => (Math.abs(b - cur) < Math.abs(a - cur) ? b : a));
        missed = gap;
        break;
      }
      if (next < 0) break;
      out.push(next);
      recent.push(Math.abs(next - cur) / (missed ? 2 : 1));
      if (recent.length > 3) recent.shift();
      T = Math.min(2 * T0, Math.max(0.5 * T0, median(recent)));
      cur = next;
    }
  }
  return out.sort((a, b) => a - b);
}

const MARGIN = 3;   // extra template samples on each side so it can be shifted during refinement

/**
 * Cycle anchors (fractional grid indices) for a cycle of about `lag` samples: picked on the filtered grid,
 * then refined on the original frames against a template re-averaged from the reps.
 */
export function segmentCycles(X, w, lag, o, matcher, means) {
  const ref = referenceWindow(X, w, lag, o);
  if (!ref) return null;
  const { h } = ref, H = h + MARGIN;
  let tpl = windowAt(X, ref.center, h);
  let idx = pickAnchors(matchProfile(X, w, tpl, h), lag, o);
  if (idx.length >= 3) {
    tpl = averageTemplate(X, idx, h);
    idx = pickAnchors(matchProfile(X, w, tpl, h), lag, o);
  }
  // first pass with free offsets, then with the baseline spread measured from those anchors
  let pos = idx.slice(), ext = null, off = null;
  for (let it = 0; it < o.refineIters; it++) {
    ext = averageTemplate(X, pos, H);
    ext.abs = ext.level.map((v, c) => v + means[c]);
    if (it > 0) off = matcher.baselineSpread(ext, H, h, pos);
    pos = pos.map((p) => matcher.refine(ext, H, h, off, p, it === 0 ? 1.5 : 0.75));
  }
  return { pos, tpl: ext, h, H, off, ref };
}

/** Timing σ (samples) and amplitude relative to the template, per anchor. */
export function anchorFits(seg, matcher, calib) {
  return seg.pos.map((p) => matcher.evaluate(seg.tpl, seg.H, seg.h, seg.off, p, calib));
}

/**
 * Anchors of the m sub-cycles inside each cycle. Sub-cycles are first located with the main template (mirrored,
 * left/right swapped, for alternating sides), then refined against a template and baseline spread of their own,
 * since a sub-movement can differ in size and level from the main one.
 */
export function subAnchors(X, w, seg, m, mirror, matcher, calib, means) {
  const { pos, tpl, h, H, off } = seg, n = X[0].length;
  let tplM = null;
  if (mirror) {
    tplM = tpl.map((_, c) => tpl[mirror[c]]);
    tplM.abs = tpl.abs.map((_, c) => tpl.abs[mirror[c]]);
  }
  const core = (T) => T.map((r) => r.subarray(H - h, H + h + 1));
  const span0 = median(pos.slice(1).map((p, i) => p - pos[i]));
  const byJ = Array.from({ length: m }, () => []);
  // between consecutive anchors, and one typical cycle before the first and after the last anchor
  for (let i = -1; i < pos.length; i++) {
    const from = i < 0 ? pos[0] - span0 : pos[i];
    const span = i >= 0 && i + 1 < pos.length ? pos[i + 1] - pos[i] : span0;
    if (span > 1.5 * span0) continue;
    for (let j = 1; j < m; j++) {
      const T = tplM && j % 2 ? tplM : tpl, Tc = core(T), guess = from + span * j / m;
      const rad = Math.max(1, Math.round(0.2 * span / m));
      let best = -1, bestU = Infinity;
      for (let q = Math.round(guess) - rad; q <= Math.round(guess) + rad; q++) {
        if (q < h || q > n - 1 - h) continue;
        const r = residualAt(X, w, Tc, h, q);
        if (r && r.g > 0.3 && r.unexplained < bestU) { bestU = r.unexplained; best = q; }
      }
      if (best >= 0 && bestU <= 0.6) byJ[j].push(matcher.refine(T, H, h, null, best, 1.5));
    }
  }
  const out = pos.map((p) => ({ p, ...matcher.evaluate(tpl, H, h, off, p, calib) }));
  for (let j = 1; j < m; j++) {
    const P = byJ[j];
    if (!P.length) continue;
    let Tj = tplM && j % 2 ? tplM : tpl, offJ = null;
    if (P.length >= 3) {
      Tj = averageTemplate(X, P, H);
      Tj.abs = Tj.level.map((v, c) => v + means[c]);
      offJ = matcher.baselineSpread(Tj, H, h, P);
    }
    for (const p0 of P) {
      const p = matcher.refine(Tj, H, h, offJ, p0, 0.75);
      out.push({ p, ...matcher.evaluate(Tj, H, h, offJ, p, calib) });
    }
  }
  return out.sort((a, b) => a.p - b.p);
}

// Mean weighted squared difference along the best DTW path (Sakoe-Chiba band), so timing differences inside
// a unit are not mistaken for shape differences.
function dtwDistance(a, b, w, band) {
  const M = a[0].length, W = M + 1;
  const acc = new Float64Array(W * W).fill(Infinity), len = new Float64Array(W * W);
  acc[0] = 0;
  for (let i = 1; i <= M; i++) {
    for (let j = Math.max(1, i - band); j <= Math.min(M, i + band); j++) {
      let s = 0, ws = 0;
      for (let c = 0; c < a.length; c++) {
        if (!(w[c] > 0)) continue;
        const d = a[c][i - 1] - b[c][j - 1];
        if (d === d) { s += w[c] * d * d; ws += w[c]; }
      }
      const k = i * W + j;
      let best = acc[k - W - 1], l = len[k - W - 1];
      if (acc[k - W] < best) { best = acc[k - W]; l = len[k - W]; }
      if (acc[k - 1] < best) { best = acc[k - 1]; l = len[k - 1]; }
      acc[k] = best + (ws ? s / ws : 0);
      len[k] = l + 1;
    }
  }
  return acc[W * W - 1] / len[W * W - 1];
}

/**
 * Units whose shapes alternate (A B A B, or A A B …) form a longer global cycle of k units.
 * Units are time-normalised and compared with DTW so tempo changes neither hide nor fake a pattern.
 */
export function unitPattern(X, w, pos, mirror, o) {
  const M = 48, U = pos.length - 1, band = Math.round(0.15 * M);
  if (U < 4) return null;
  const units = [];
  for (let u = 0; u < U; u++) {
    units.push(X.map((x) => {
      const r = new Float64Array(M);
      for (let k = 0; k < M; k++) r[k] = sampleCubic(x, pos[u] + (pos[u + 1] - pos[u]) * k / M);
      return r;
    }));
  }
  const dist = (a, b, mirrored) => dtwDistance(a, mirrored ? b.map((_, c) => b[mirror[c]]) : b, w, band);
  // movement variance inside a unit, so that differences from sway or noise alone do not count as a pattern
  let vs = 0, vw = 0;
  for (const unit of units) {
    unit.forEach((r, c) => {
      if (!(w[c] > 0)) return;
      const m = mean(r);
      for (const v of r) if (v === v) { vs += w[c] * (v - m) ** 2; vw += w[c]; }
    });
  }
  const unitVar = vw ? vs / vw : 0;
  const diag = [];
  for (const k of [2, 3]) {
    if (U < 2 * k + 1) break;
    const same = [], cross = [];
    for (let u = 0; u + k < U; u++) same.push(dist(units[u], units[u + k]));
    for (let u = 0; u < U; u++) for (let j = 1; j < k && u + j < U; j++) cross.push(dist(units[u], units[u + j]));
    const ms = median(same), mc = median(cross);
    diag.push({ k, ratio: ms / mc, diff: mc / (2 * unitVar) });
    if (!(mc > o.patternMinDiff * 2 * unitVar) || !(ms < o.patternRatio * mc)) continue;
    let type = 'repeat';
    if (k === 2 && mirror) {
      const mm = [];
      for (let u = 0; u + 1 < U; u++) mm.push(dist(units[u], units[u + 1], true));
      if (median(mm) < o.patternRatio * mc) type = 'alternating';
    }
    return { k, type, ratio: ms / mc, diag };
  }
  return { k: 0, diag };
}

/**
 * Period and per-cycle durations from anchor times (s); longer intervals count as missed reps.
 *   period    – average cycle duration: time spanned by the complete cycles / their number
 *   precision – standard uncertainty of that measured average (from the timing σ of the first and last anchors)
 *   ci95      – 95 % interval of the person's mean cycle duration, given the cycle-to-cycle variation
 */
export function cycleStats(times, sigmas) {
  const n = times.length;
  if (n < 2) return { count: n, period: NaN, cycles: [], gaps: [] };
  const iv = times.slice(1).map((t, i) => t - times[i]);
  const Tm = median(iv);
  const cycles = [], gaps = [];
  let total = 0;
  for (let i = 0; i < iv.length; i++) {
    const k = Math.max(1, Math.round(iv[i] / Tm));
    total += k;
    if (k === 1) cycles.push({ t: times[i], duration: iv[i], sigma: Math.hypot(sigmas[i] || 0, sigmas[i + 1] || 0) });
    else gaps.push({ t: times[i], missing: k - 1 });
  }
  const period = (times[n - 1] - times[0]) / total;
  const d = cycles.map((c) => c.duration), mu = mean(d);
  const sd = d.length > 1 ? Math.sqrt(d.reduce((s, v) => s + (v - mu) ** 2, 0) / (d.length - 1)) : NaN;
  const half = tCrit975(d.length - 1) * sd / Math.sqrt(d.length);
  const trend = d.length >= 3 ? linfit(d.map((_, i) => i), d) : null;
  return {
    count: n,
    cyclesSpanned: total,
    period,
    precision: Math.hypot(sigmas[0] || 0, sigmas[n - 1] || 0) / total,
    ci95: [period - half, period + half],
    sd,
    median: median(d),
    cv: sd / mu,
    driftPerCycle: trend ? trend.b : 0,
    cycles,
    gaps,
  };
}

/**
 * Rep phases from the weighted joint speed: each rep goes rest → far turnaround → rest.
 * Times are fractional sample indices; out/back are movement times, hold/pause are near-still times.
 */
export function repPhases(X, w, fs, o) {
  const n = X[0].length, sp = speedProfile(X, w);
  const peak = quantile(sp, 0.95);
  if (!(peak > 0)) return null;
  const slow = o.turnSpeed * peak, still = o.holdSpeed * peak;

  const zones = [];
  for (let i = 1, s = -1; i < n - 1; i++) {
    const isSlow = !(sp[i] >= slow);
    if (isSlow && s < 0) s = i;
    if (s >= 0 && (!isSlow || i === n - 2)) { zones.push({ a: s, b: isSlow ? i : i - 1 }); s = -1; }
  }
  if (zones.length < 3) return null;
  const rest = X.map((x) => x[zones[0].a]);
  for (const z of zones) {
    let m = z.a;
    for (let i = z.a; i <= z.b; i++) if (sp[i] < sp[m]) m = i;
    z.min = m;
    let num = 0, ws = 0;
    for (let c = 0; c < X.length; c++) {
      const v = X[c][m] - rest[c];
      if (w[c] > 0 && v === v) { num += w[c] * v * v; ws += w[c]; }
    }
    z.dist = ws ? Math.sqrt(num / ws) : NaN;
  }
  // two groups of turnaround poses: near the starting pose (rest) and away from it (far)
  const ds = zones.map((z) => z.dist).filter(isNum);
  let lo = Math.min(...ds), hi = Math.max(...ds);
  for (let it = 0; it < 20; it++) {
    const thr = (lo + hi) / 2, A = ds.filter((d) => d < thr), B = ds.filter((d) => d >= thr);
    if (!A.length || !B.length) return null;
    lo = mean(A); hi = mean(B);
  }
  if (!(hi > 3 * lo)) return null;
  const thr = (lo + hi) / 2;
  for (const z of zones) z.far = z.dist >= thr;

  const crossUp = (z) => {
    for (let i = z.b; i > z.a; i--) if (sp[i - 1] < still && sp[i] >= still) return i - 1 + (still - sp[i - 1]) / (sp[i] - sp[i - 1]);
    return z.min;
  };
  const crossDown = (z) => {
    for (let i = z.a; i < z.b; i++) if (sp[i] >= still && sp[i + 1] < still) return i + (sp[i] - still) / (sp[i] - sp[i + 1]);
    return z.min;
  };
  const stillSpan = (z) => {
    let first = -1, last = -1;
    for (let i = z.a; i <= z.b; i++) if (sp[i] < still) { if (first < 0) first = i; last = i; }
    return first < 0 ? null : [first, last];
  };
  const reps = [];
  for (let i = 0; i < zones.length; i++) {
    if (zones[i].far) continue;
    let j = i + 1;
    while (j < zones.length && zones[j].far) j++;
    if (j >= zones.length) break;
    if (j - i === 2) {
      const R1 = zones[i], F = zones[i + 1], R2 = zones[j];
      const s = stillSpan(F), p = stillSpan(R2);
      const start = crossUp(R1), end = crossDown(R2), turn = s ? (s[0] + s[1]) / 2 : F.min;
      reps.push({
        start, turn, end,
        out: (turn - start) / fs,
        back: (end - turn) / fs,
        hold: s ? (s[1] - s[0] + 1) / fs : 0,
        pause: j < zones.length - 1 ? (p ? (p[1] - p[0] + 1) / fs : 0) : NaN,
      });
    }
    i = j - 1;
  }
  return reps;
}
