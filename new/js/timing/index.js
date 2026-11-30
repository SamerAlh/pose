// js/timing/index.js
// Timing engine: sets, global period, per-cycle durations, nested periods and rep phases from joint-angle
// (or any multichannel) time series. Pure computation; works on recorded or imported data in the browser or Node.
//
// Levels reported:
//   session  → sets (work / rest) and the set-to-set cycle when there are several sets
//   set      → global period of the full movement cycle, each cycle's own duration, tempo drift
//   inner    → periods nested inside the cycle (alternating sides, repeated sub-movements, faster channels)
//   rep      → phases: out, hold, back, pause

import { isNum, median, mean, clamp, robustSigma, hampel, resampleUniform, butter2Lowpass, filtfilt, tCrit975 } from './dsp.js';
import { lagProfiles, similarity, pickRepeatLag, spectralPeriod, nestedPeriods } from './period.js';
import { findSets, frameMatcher, segmentCycles, anchorFits, subAnchors, unitPattern, cycleStats, repPhases } from './segment.js';
import { keyPositions, phaseStats } from './phases.js';

export const TIMING_DEFAULTS = {
  fs: null,             // analysis rate (Hz); null = the recording's own frame rate
  confMin: 0.3,         // samples below this keypoint confidence are dropped
  hampelSigma: 3,       // outlier threshold in robust sigmas
  maxGap: 0.25,         // longest hole (s) bridged by interpolation
  cutoffHz: null,       // zero-phase low-pass cutoff; null = 8 harmonics of the rep frequency, within 2.5–12 Hz
  minPeriod: 0.3,       // s
  maxPeriod: 12,        // s
  setWindow: 2,         // s, window of the movement detector
  minRest: 4,           // s, shorter pauses stay inside a set
  minSet: 2.5,          // s
  delta: 0.08,          // a shorter lag wins when it repeats within this similarity of the best lag
  minProm: 0.25,        // a similarity peak must rise this much above the dip before it
  minSimilarity: 0.3,   // weakest similarity accepted as a repetition
  refSpeed: 0.2,        // the template spans the fastest movement while speed stays above this fraction of its peak
  maxMatch: 0.6,        // largest normalised template mismatch accepted as a rep
  tempoPenalty: 2,      // weight of tempo regularity when choosing the next rep
  refineIters: 3,       // template re-averaging / sub-frame refinement passes
  patternRatio: 0.5,    // same-type units must be this much closer than neighbouring units
  patternMinDiff: 0.015, // and neighbouring units must differ by at least this fraction of the movement
  turnSpeed: 0.25,      // fraction of peak joint speed that marks a turnaround
  holdSpeed: 0.1,       // fraction of peak joint speed that counts as still
  weights: null,        // optional { channel: multiplier }
  phases: {},           // key positions and phase timing: overrides of phases.js PHASE_DEFAULTS
  mirrorPairs: 'auto',  // [['KL','KR'], …], 'auto' pairs names ending in L/R, or null
};

/** Convert recorded rows ({ t, AL, AR, … }) into engine input. */
export function rowsToInput(rows, keys) {
  return {
    t: rows.map((r) => r.t),
    channels: Object.fromEntries(keys.map((k) => [k, rows.map((r) => (isNum(r[k]) ? r[k] : NaN))])),
  };
}

/**
 * @param {{ t: number[], channels: Object<string, number[]>, conf?: Object<string, number[]> }} input
 *   t in seconds (one entry per frame, ideally the frame's own timestamp); channels in degrees.
 * @param {Partial<typeof TIMING_DEFAULTS>} options
 */
export function analyzeTiming(input, options = {}) {
  const o = { ...TIMING_DEFAULTS, ...options };
  const names = Object.keys(input?.channels || {});
  const t = Array.from(input?.t || [], Number);
  if (!names.length || t.length < 10) return { ok: false, reason: 'not enough data', sets: [] };

  const order = t.map((_, i) => i).sort((i, j) => t[i] - t[j]);
  const ts = Float64Array.from(order, (i) => t[i]);
  const dts = [];
  for (let i = 1; i < ts.length; i++) { const d = ts[i] - ts[i - 1]; if (d > 0) dts.push(d); }
  const fsNative = 1 / median(dts), fs = o.fs || fsNative, t0 = ts[0];
  const n = Math.floor((ts[ts.length - 1] - t0) * fs + 1e-6) + 1;
  const half = Math.max(3, Math.round(0.05 * fsNative));
  // outlier-cleaned frames at their own timestamps (used for sub-frame timing) and a uniform grid (for the rest)
  const clean = names.map((name) => {
    const v = input.channels[name], c = input.conf?.[name];
    const x = Float64Array.from(order, (i) => (isNum(v[i]) && (!c || c[i] >= o.confMin) ? v[i] : NaN));
    return hampel(x, half, o.hampelSigma);
  });
  const frames = { t: ts, x: clean };
  const raw = clean.map((x) => resampleUniform(ts, x, t0, fs, n, o.maxGap));
  const userW = names.map((nm) => o.weights?.[nm] ?? 1);
  const mirror = mirrorMap(names, o.mirrorPairs);

  // pass 1 with default smoothing gives the sets and a coarse period for the adaptive cutoff
  let fc = o.cutoffHz || Math.min(6, 0.4 * fs);
  let pre = smooth(raw, fs, fc, userW);
  let sets = findSets(pre.X, fs, pre.noiseVar, o);
  if (!o.cutoffHz && sets.length) {
    const coarse = sets.map(([a, b]) => coarsePeriod(pre, a, b, fs, o)).filter(isNum);
    if (coarse.length) {
      fc = clamp(8 / median(coarse), 2.5, Math.min(12, 0.4 * fs));
      pre = smooth(raw, fs, fc, userW);
      sets = findSets(pre.X, fs, pre.noiseVar, o);
    }
  }
  const ctx = { fs, t0, fc, names, mirror, frames, o };
  const results = sets.map(([a, b]) => analyzeSet(pre, a, b, ctx));
  return summarize(results, { fs, fc, weights: Object.fromEntries(names.map((nm, c) => [nm, pre.w[c]])) });
}

function mirrorMap(names, pairs) {
  if (!pairs) return null;
  const list = pairs === 'auto'
    ? names.filter((nm) => nm.length > 1 && nm.endsWith('L')).map((nm) => [nm, nm.slice(0, -1) + 'R'])
    : pairs;
  const map = names.map((_, i) => i);
  let any = false;
  for (const [l, r] of list) {
    const i = names.indexOf(l), j = names.indexOf(r);
    if (i >= 0 && j >= 0) { map[i] = j; map[j] = i; any = true; }
  }
  return any ? map : null;
}

// Zero-phase low-pass of every channel; weights ∝ 1 / noise variance (estimated from what the filter removed).
function smooth(raw, fs, fc, userW) {
  const coef = butter2Lowpass(fc, fs), padlen = Math.max(9, Math.round(3 * fs / fc));
  const X = raw.map((x) => filtfilt(coef, x, padlen));
  const sig = raw.map((x, c) => {
    const res = [];
    for (let i = 0; i < x.length; i++) if (isNum(x[i]) && isNum(X[c][i])) res.push(x[i] - X[c][i]);
    return { s: Math.max(robustSigma(res) || 0, 0.2), valid: res.length / x.length };
  });
  let w = sig.map(({ s, valid }, c) => (valid > 0.3 ? userW[c] * valid / (s * s) : 0));
  const wm = mean(w.filter((v) => v > 0));
  w = w.map((v) => (v > 0 ? v / wm : 0));
  const noiseVar = sig.reduce((acc, { s }) => acc + s * s * Math.min(1, 2 * fc / fs), 0);
  return { X, w, noise: sig.map(({ s }) => s), noiseVar };
}

function meanOf(x) {
  let s = 0, k = 0;
  for (const v of x) if (v === v) { s += v; k++; }
  return k ? s / k : 0;
}

const centered = (x, m = meanOf(x)) => Float64Array.from(x, (v) => v - m);

function meanSquare(x) {
  let s = 0, k = 0;
  for (const v of x) if (v === v) { s += v * v; k++; }
  return k ? s / k : 0;
}

function lagRange(n, fs, o) {
  const lo = Math.max(2, Math.round(o.minPeriod * fs)), hi = Math.min(Math.round(o.maxPeriod * fs), Math.floor(n / 2));
  return hi > lo + 2 ? [lo, hi] : null;
}

// The lag search only needs ~30 Hz; the data are already low-passed, so plain decimation keeps it fast at high
// frame rates. Final timing always uses the original frames.
const decimation = (fs) => Math.max(1, Math.round(fs / 30));
const decimate = (x, q) => (q === 1 ? x : Float64Array.from({ length: Math.ceil(x.length / q) }, (_, i) => x[i * q]));

function coarsePeriod(pre, a, b, fs, o) {
  const q = decimation(fs), X = pre.X.map((x) => decimate(centered(x.subarray(a, b)), q));
  const range = lagRange(X[0].length, fs / q, o);
  if (!range) return NaN;
  const rep = pickRepeatLag(similarity(lagProfiles(X, range[1]), X.map(meanSquare), pre.w), range[0], range[1], o);
  return rep ? (rep.lag * q) / fs : NaN;
}

// Timing σ is inflated by 1.25 for rep-to-rep shape differences the white-noise formula ignores
// (calibrated on bench/timing-bench.js; re-check on real recordings).
const SIGMA_CALIB = 1.25 ** 2;

function analyzeSet(pre, a, b, { fs, t0, fc, names, mirror, frames, o }) {
  const n = b - a, toTime = (p) => t0 + (a + p) / fs;
  const toRep = (r) => ({ ...r, start: toTime(r.start), turn: toTime(r.turn), end: toTime(r.end) });
  const base = { ok: false, start: toTime(0), end: toTime(n - 1) };
  const means = pre.X.map((x) => meanOf(x.subarray(a, b)));
  const X = pre.X.map((x, c) => centered(x.subarray(a, b), means[c]));
  // key positions and the phases of every rep (times in s)
  const keysOf = (w) => {
    const kp = keyPositions(X, w, fs, { means, noise: pre.noise, fc, ...o.phases });
    if (!kp) return null;
    const stats = phaseStats(kp, fs);
    return {
      keys: kp.keys.map((k) => ({ ...k, at: k.at.map(toTime) })),
      far: kp.far, path: kp.path,
      reps: kp.reps.map((r) => ({
        ...r, start: toTime(r.start), end: toTime(r.end), turn: toTime(r.turn),
        phases: r.phases.map((ph) => ({ ...ph, a: toTime(ph.a), b: toTime(ph.b), dur: (ph.b - ph.a) / fs })),
      })),
      stats,
      stops: kp.stops.map((s) => ({ ...s, m: toTime(s.m), a: toTime(s.a), b: toTime(s.b) })),
      components: kp.components, speedNoise: kp.speedNoise, tolerance: kp.tolerance,
    };
  };
  // without a repetition there is no period, but a single rep still has its phases
  const single = (reason) => ({ ...base, reason, reps: repPhases(X, pre.w, fs, o)?.map(toRep) ?? null, keys: keysOf(pre.w) });
  // lag search on a ~30 Hz copy (lags in its samples), everything else at the full rate
  const q = decimation(fs), fsd = fs / q, Xd = X.map((x) => decimate(x, q)), varD = Xd.map(meanSquare);
  const range = lagRange(Xd[0].length, fsd, o);
  if (!range) return single('set too short for a period');
  const [tauMin, tauMax] = range;
  const D = lagProfiles(Xd, tauMax), S = similarity(D, varD, pre.w);
  const rep = pickRepeatLag(S, tauMin, tauMax, o);
  if (!rep) return single('no repetition found');
  const spec = spectralPeriod(Xd, pre.w, fsd, o.minPeriod, Math.min(o.maxPeriod, n / fs / 2));

  // favour channels that actually repeat at this lag
  const k = Math.round(rep.lag);
  const w = pre.w.map((wc, c) => (varD[c] > 0 && isNum(D[c][k]) ? wc * clamp(1 - D[c][k] / (2 * varD[c]), 0.05, 1) : 0));
  const matcher = frameMatcher(frames, w, pre.noise, fs, t0 + a / fs);
  let seg = segmentCycles(X, w, rep.lag * q, o, matcher, means);
  if (!seg || seg.pos.length < 2) return { ...base, reason: 'could not lock onto the reps' };
  const spacing = (s) => median(s.pos.slice(1).map((p, i) => p - s.pos[i]));

  // Global cycle and nested periods. Either the matched units alternate (A B A B → the global cycle is k units;
  // re-segment at that length so the template is one consistent movement), or the cycle contains sub-cycles.
  const inner = [];
  const pattern = unitPattern(X, w, seg.pos, mirror, o);
  const nests = [];
  if (pattern?.k) {
    const segG = segmentCycles(X, w, pattern.k * spacing(seg), o, matcher, means);
    if (segG && segG.pos.length >= 2) {
      seg = segG;
      nests.push({ type: pattern.type, m: pattern.k, strength: 1 - pattern.ratio });
    }
  } else {
    nests.push(...nestedPeriods({ X: Xd, D, S, variances: varD, w, names, mirror, lag: spacing(seg) / q, tauMin }));
  }
  const fits = anchorFits(seg, matcher, SIGMA_CALIB), sig = fits.map((f) => f.sigma);
  for (const nest of nests) {
    if (nest.type === 'channels') {
      inner.push({ type: nest.type, m: nest.m, period: nest.lag / fsd, channels: nest.channels });
      continue;
    }
    const subs = subAnchors(X, w, seg, nest.m, nest.type === 'alternating' ? mirror : null, matcher, SIGMA_CALIB, means);
    inner.push(levelFromAnchors(nest.type, nest.m, subs.map((s) => toTime(s.p)), subs.map((s) => s.sigma / fs), {
      amplitude: subs.map((s) => s.gain),
      similarity: nest.strength,
    }));
  }

  const stats = cycleStats(seg.pos.map(toTime), sig.map((s) => s / fs));
  const phases = repPhases(X, w, fs, o);
  const unitPeriod = inner.find((l) => l.cycles)?.period ?? stats.period;
  return {
    ...base,
    ok: true,
    period: stats.period,
    precision: stats.precision,
    ci95: stats.ci95,
    count: stats.count,
    cyclesSpanned: stats.cyclesSpanned,
    anchors: seg.pos.map(toTime),
    anchorSigma: sig.map((s) => s / fs),
    amplitude: fits.map((f) => f.gain),
    cycles: stats.cycles,
    gaps: stats.gaps,
    sd: stats.sd,
    median: stats.median,
    cv: stats.cv,
    driftPerCycle: stats.driftPerCycle,
    inner,
    reps: phases ? phases.map(toRep) : null,
    keys: keysOf(w),
    voters: {
      similarity: rep.lag / fsd,
      spectrum: spec?.period ?? NaN,
      anchors: stats.period,
      spectrumRelation: relation(spec?.period, stats.period, unitPeriod),
    },
    quality: {
      medianAnchorSigma: median(sig) / fs,
      repeatSimilarity: rep.value,
      cutoffHz: fc,
      unitPattern: pattern?.diag ?? null,
      template: { reference: toTime(seg.ref.center), halfWidth: seg.h / fs },
    },
  };
}

function levelFromAnchors(type, m, times, sigmas, extra) {
  const st = cycleStats(times, sigmas);
  return {
    type, m, period: st.period, precision: st.precision, ci95: st.ci95, count: st.count,
    anchors: times, cycles: st.cycles, cv: st.cv, ...extra,
  };
}

// How the spectral estimate relates to the anchor-based period (agreement is the expected case).
function relation(spec, period, unit) {
  if (!isNum(spec) || !isNum(period)) return 'n/a';
  const near = (a, b) => Math.abs(Math.log(a / b)) < 0.1;
  if (near(spec, period)) return 'agree';
  if (near(spec, unit)) return 'inner';
  for (let m = 2; m <= 4; m++) {
    if (near(spec * m, period)) return `1/${m}`;
    if (near(spec, period * m)) return `×${m}`;
  }
  return 'disagree';
}

function summarize(sets, info) {
  const ok = sets.filter((s) => s.ok && isNum(s.period));
  const out = { ok: ok.length > 0, ...info, sets };
  if (!ok.length) return { ...out, reason: sets[0]?.reason || 'no active set found' };
  // overall period: all complete cycles of all sets together
  const C = ok.reduce((acc, s) => acc + s.cyclesSpanned, 0);
  out.period = ok.reduce((acc, s) => acc + s.period * s.cyclesSpanned, 0) / C;
  out.precision = Math.sqrt(ok.reduce((acc, s) => acc + (s.precision * s.cyclesSpanned) ** 2, 0)) / C;
  const d = ok.flatMap((s) => s.cycles.map((c) => c.duration));
  const mu = mean(d), sd = d.length > 1 ? Math.sqrt(d.reduce((acc, v) => acc + (v - mu) ** 2, 0) / (d.length - 1)) : NaN;
  const half = tCrit975(d.length - 1) * sd / Math.sqrt(d.length);
  out.ci95 = [out.period - half, out.period + half];
  out.count = ok.reduce((acc, s) => acc + s.count, 0);
  if (ok.length > 1) {
    const starts = ok.map((s) => s.start), work = ok.map((s) => s.end - s.start);
    out.setCycle = {
      period: median(starts.slice(1).map((v, i) => v - starts[i])),
      work: median(work),
      rest: median(ok.slice(1).map((s, i) => s.start - ok[i].end)),
    };
  }
  return out;
}
