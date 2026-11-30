// js/timing/phases.js
// Key positions and phase timing, for any exercise. A rep is a path between key positions: the poses where the
// movement stops (a hold) or turns around. Found from the movement speed:
//   - a stop is a dip of the speed under 30% of the peak speeds of the moves on both sides (a turnaround, a hold, a
//     pause half-way); wobbles inside a hold (peaks far below the fastest move, or moves that go nowhere) are not moves;
//   - its hold runs from where the move before it slows under 10% of its own peak speed to where the move after it
//     passes 10% of its own peak (the usual definition of movement offset and onset), so a slow lowering and a fast
//     lift are each timed against their own speed; a hold shorter than 0.2 s is a turn (hold 0, at the slowest moment);
//   - the moves are the stretches between the holds.
// Live, the rep counter times each rep along its movement coordinate (repTiming). On a whole recording the stops of
// all reps are grouped by pose into key positions, which gives the path of a rep (start → … → far → … → start) and
// the duration of every phase of every rep (keyPositions).
// Pure computation (no DOM).

import { isNum, median, quantile, parabolicOffset, goldenMin } from './dsp.js';

export const PHASE_DEFAULTS = {
  stopFrac: 0.3,    // a stop: the speed dips under this share of the peak speeds on both sides…
  dwell: 0.2,       // … and over ±this many s around it the pose moves less than…
  dwellFrac: 0.5,   // … this share of what the slower neighbouring move covers in that time
  stillFrac: 0.1,   // a hold: the speed is under this share of the neighbouring move's peak speed
  minHold: 0.2,     // s, a shorter hold is a turn
  moveFrac: 0.15,   // a move peaks at no less than this share of the fastest move…
  dispFrac: 0.15,   // … and goes at least this share of the largest move's distance (else it is a wobble)
  smooth: 0.1,      // s, the speed is averaged over this window first
  stillNoise: 2,    // the still threshold is at least this many times the speed of a still body (keypoint noise)…
  wobbleNoise: 3,   // … and a move peaks at least this many times above it
  keyTol: 0.25,     // stops nearer than this share of the movement's range (and 6°) are one key position
  minKeyShare: 0.4, // a key position is visited in at least this share of the reps
  maxComponents: 3, // the speed is measured in the plane (or space) of the movement's main components…
  explained: 0.9,   // … as many as carry this share of the movement
  fitSnr: 15,       // a move whose peak speed is under this many times the speed noise is timed by a fitted movement…
  fitRms: 0.08,     // … when the fit leaves less than this share of the move unexplained (RMS)
};

// value of a signal at a fractional index (linear)
function at(x, f) {
  const i = Math.floor(f), u = f - i;
  if (i < 0) return x[0];
  if (i >= x.length - 1) return x[x.length - 1];
  return x[i] + u * (x[i + 1] - x[i]);
}

// mean of x over ±h samples around i (NaN skipped): a position less noisy than one frame
function meanAround(x, i, h = 2) {
  const c = Math.round(i);
  let acc = 0, k = 0;
  for (let j = Math.max(0, c - h); j <= Math.min(x.length - 1, c + h); j++) if (x[j] === x[j]) { acc += x[j]; k++; }
  return k ? acc / k : NaN;
}

// centred moving average over ±h samples
function smoothed(s, lo, hi, h) {
  const out = new Float64Array(hi - lo);
  for (let i = lo; i < hi; i++) {
    let acc = 0, k = 0;
    for (let j = Math.max(lo, i - h); j <= Math.min(hi - 1, i + h); j++) { acc += s[j]; k++; }
    out[i - lo] = acc / k;
  }
  return out;
}

/**
 * Stops along a speed profile s (one value per sample, any unit; NaN splits it). Options:
 *   disp(i, j)  how far the pose moved between samples i and j (moves that go nowhere are wobbles)
 *   noise       the speed of a still body (keypoint noise; 0 = unknown)
 *   track       the position, as one or more components (arrays like s): a move next to a hold is then fitted with
 *               a smooth movement where the speed is too noisy to time it (see refineMoves)
 *   times       each sample's time (s) when the samples are not evenly spaced (else index / fs)
 * Returns the stops in time order as fractional sample indices: { m: slowest moment, a, b: hold start and end
 * (a = b = m for a turn), openA / openB: the stop runs into the edge of the data (its hold may be longer),
 * peakL / peakR: the peak speeds of the moves before and after (NaN at an edge), noise: the speed noise measured }.
 */
export function findStops(s, fs, o = PHASE_DEFAULTS, { disp = null, noise = 0, track = null, times = null } = {}) {
  const out = [];
  for (let i = 0; i < s.length;) {
    if (!isNum(s[i])) { i++; continue; }
    let j = i;
    while (j < s.length && isNum(s[j])) j++;
    if (j - i >= 5) out.push(...stopsInRun(s, i, j, fs, o, disp, noise));
    i = j;
  }
  if (track) refineMoves(out, track, times, fs, o);
  return out;
}

// A move whose speed ramps up linearly over the first share r of its time, stays steady, and ramps down over the
// last r: the share of the way covered at u = 0 … 1. r = 0.5 is a triangle, close to the bell-shaped speed of a
// smooth reaching movement; a small r is a steady tempo. Its speed is under 10% of the peak for 0.1·r of the time at
// each end, where it has covered about 0.5% of the way whatever r (a minimum-jerk move: 0.56% at its own 10% point).
function trapezoid(u, r) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const v = 1 / (1 - r);
  if (u < r) return v * u * u / (2 * r);
  if (u > 1 - r) return 1 - v * (1 - u) * (1 - u) / (2 * r);
  return v * (u - r / 2);
}
const RAMPS = [0.08, 0.2, 0.35, 0.5];

// Least-squares fit y ≈ c0 + c1 · trapezoid((t − ts) / D, r) (c0, c1 solved exactly for each ts, D, r): a grid over
// r, D = 0.5…2 × D0 and ts = ts0 ± 0.4·D0, then golden-section refinement. rms is relative to the fitted size c1.
function fitMove(t, y, ts0, D0) {
  // residual in one pass from the sums (c0, c1 eliminated); `step` thins the samples for the coarse search
  const fit = (ts, D, r, step = 1) => {
    let n = 0, sg = 0, sgg = 0, sy = 0, sgy = 0, syy = 0;
    for (let i = 0; i < t.length; i += step) {
      const g = trapezoid((t[i] - ts) / D, r), v = y[i];
      n++; sg += g; sgg += g * g; sy += v; sgy += g * v; syy += v * v;
    }
    const det = n * sgg - sg * sg;
    if (!(det > 1e-12)) return { e: Infinity, c0: 0, c1: 0, n };
    const c1 = (n * sgy - sg * sy) / det, c0 = (sy - c1 * sg) / n;
    const e = syy - 2 * c0 * sy - 2 * c1 * sgy + n * c0 * c0 + 2 * c0 * c1 * sg + c1 * c1 * sgg;
    return { e: Math.max(0, e), c0, c1, n };
  };
  const step = Math.max(1, Math.ceil(t.length / 80));
  let ts = ts0, D = D0, r = 0.5, e = Infinity;
  for (const rr of RAMPS) {
    for (let a = 0; a <= 12; a++) {
      const Da = D0 * 0.5 * 4 ** (a / 12);
      for (let b = 0; b <= 20; b++) {
        const tb = ts0 - 0.4 * D0 + 0.04 * b * D0, err = fit(tb, Da, rr, step).e;
        if (err < e) { e = err; ts = tb; D = Da; r = rr; }
      }
    }
  }
  for (let it = 0; it < 3; it++) {
    ts = goldenMin((x) => fit(x, D, r).e, ts - 0.05 * D0, ts + 0.05 * D0, 1e-4 * D0).x;
    D = goldenMin((x) => fit(ts, x, r).e, D * 0.9, D * 1.1, 1e-4 * D0).x;
    r = goldenMin((x) => fit(ts, D, x).e, Math.max(0.02, r - 0.12), Math.min(0.5, r + 0.12), 1e-3).x;
  }
  const res = fit(ts, D, r);
  return { ts, D, r, c1: res.c1, rms: Math.sqrt(res.e / res.n) / Math.abs(res.c1 || 1) };
}

// Where the speed is noisy (a slow or small move: its peak under fitSnr × the speed noise), the ends of a move next to
// a hold are taken from a smooth move fitted to its position: from all of its frames instead of the few noisy ones
// where the speed crosses 10% of its peak. The fitted ends are the fitted move's own 10%-speed points, so both ways
// time the same thing. A turn stays at its slowest moment.
function refineMoves(stops, track, times, fs, o) {
  if (!(o.fitSnr > 0)) return;
  const n = track[0].length, K = track.length;
  const T = (x) => (times ? at(times, x) : x / fs);
  const index = (tt) => {
    if (!times) return tt * fs;
    let lo = 0, hi = n - 1;
    if (tt <= times[0]) return 0;
    if (tt >= times[hi]) return hi;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= tt) lo = mid; else hi = mid; }
    return lo + (tt - times[lo]) / (times[hi] - times[lo]);
  };
  const poseOf = (s) => {
    const a = Math.round(s.a), b = Math.round(s.b);
    return track.map((x) => median(Array.from(x.subarray(a, b + 1))));
  };
  for (let k = 0; k + 1 < stops.length; k++) {
    const A = stops[k], B = stops[k + 1];
    const holdA = A.b > A.a, holdB = B.b > B.a, move = B.a - A.b;
    if ((!holdA && !holdB) || !(move > 3)) continue;
    const peak = Math.min(isNum(A.peakR) ? A.peakR : Infinity, isNum(B.peakL) ? B.peakL : Infinity);
    if (!(peak < o.fitSnr * (A.noise || 0))) continue;
    // the move, with up to one move length of each hold (at most half of it) on either side
    const i0 = Math.max(0, Math.floor(holdA ? Math.max(A.b - move, (A.a + A.b) / 2) : A.m));
    const i1 = Math.min(n - 1, Math.ceil(holdB ? Math.min(B.a + move, (B.a + B.b) / 2) : B.m));
    const PA = poseOf(A), PB = poseOf(B);
    let len2 = 0;
    for (let c = 0; c < K; c++) len2 += (PB[c] - PA[c]) ** 2;
    if (!(len2 > 0)) continue;
    const tt = [], yy = [];
    for (let i = i0; i <= i1; i++) {
      let y = 0, ok = true;
      for (let c = 0; c < K && ok; c++) { const v = track[c][i]; if (v === v) y += (v - PA[c]) * (PB[c] - PA[c]); else ok = false; }
      if (!ok) { tt.length = 0; break; }
      tt.push(T(i));
      yy.push(y / len2);
    }
    if (tt.length < 8) continue;
    const D0 = (T(B.a) - T(A.b)) / 0.9, f = fitMove(tt, yy, T(A.b) - 0.05 * D0, D0);
    if (!(f.rms < o.fitRms) || !(f.c1 > 0.6 && f.c1 < 1.4)) continue;
    if (holdA) A.b = index(f.ts + 0.1 * f.r * f.D);
    if (holdB) B.a = index(f.ts + (1 - 0.1 * f.r) * f.D);
    A.fitted = B.fitted = true;
  }
  // a hold left shorter than minHold (or overlapping a move) is a turn
  for (const s of stops) {
    if (s.openA || s.openB) continue;
    if (!(T(s.b) - T(s.a) >= o.minHold)) { const c = s.b >= s.a ? s.m : (s.a + s.b) / 2; s.a = s.b = c; }
    s.m = Math.min(s.b, Math.max(s.a, s.m));
  }
}

// Keypoint noise adds to the measured speed, so a slow move seems to end later and start earlier than it does (its
// speed hides under the noise). The holds are found first with the noise as a floor; the noise power is then measured
// in the middle of those holds (where the body is still) and removed from the squared speed (the squared speed of a
// movement plus independent noise is, on average, the sum of both), and the holds are found again on what is left.
function stopsInRun(s0, lo, hi, fs, o, disp, noise) {
  const h = Math.max(0, Math.floor(o.smooth * fs / 2));   // ±1 frame at 30 fps: a fast turn is only a few frames wide
  const first = detect(smoothed(s0, lo, hi, h), lo, fs, o, disp, o.stillNoise * noise, o.wobbleNoise * noise);
  const z = [];
  for (const st of first) {
    const a = Math.ceil(st.a + 0.2 * (st.b - st.a)), b = Math.floor(st.b - 0.2 * (st.b - st.a));
    if (b - a >= 0.2 * fs) for (let i = a; i <= b; i++) z.push(s0[i] * s0[i]);
  }
  let N = noise * noise;
  if (z.length >= 0.5 * fs) {
    const cap = 20 * median(z), kept = z.filter((v) => v <= cap);   // a rare glitch left in the data
    N = kept.reduce((acc, v) => acc + v, 0) / kept.length;
  }
  if (!(N > 0)) return first.map((st) => ({ ...st, noise }));
  const sq = Float64Array.from(s0, (v) => v * v), z2 = smoothed(sq, lo, hi, h);
  const s = z2.map((v) => Math.sqrt(Math.max(0, v - N)));
  return detect(s, lo, fs, o, disp, 0, 0).map((st) => ({ ...st, noise: Math.sqrt(N) }));
}

// Stops on a smoothed speed s (indices local to the run starting at lo); floor: lowest still threshold, wobble:
// lowest peak speed of a move.
function detect(s, lo, fs, o, disp, floor, wobble) {
  const L = s.length;
  // alternating extremes; the edges count as a peak when the speed falls from them, as a dip when it rises
  const ex = [];
  let dir = 0;
  for (let i = 1; i < L; i++) {
    const d = Math.sign(s[i] - s[i - 1]);
    if (!d) continue;
    if (!dir) ex.push({ i: 0, max: d < 0 });
    else if (d !== dir) ex.push({ i: i - 1, max: dir > 0 });
    dir = d;
  }
  if (!dir) return [];
  ex.push({ i: L - 1, max: dir > 0 });
  const v = (e) => s[e.i];
  // remove a peak with the higher of its neighbouring dips, or a dip with the lower of its neighbouring peaks
  const dropPeak = (k) => {
    const l = ex[k - 1], r = ex[k + 1];
    if (l && r) ex.splice(v(l) > v(r) ? k - 1 : k, 2);
    else ex.splice(k, 1);
  };
  const dropDip = (k) => {
    const l = ex[k - 1], r = ex[k + 1];
    if (l && r) ex.splice(v(l) < v(r) ? k - 1 : k, 2);
    else ex.splice(k, 1);
  };
  for (let guard = 0; guard < 10000; guard++) {
    const peaks = ex.filter((e) => e.max);
    if (!peaks.length) break;
    const top = Math.max(...peaks.map(v));
    // a peak far below the fastest move is a wobble inside a stop
    let k = -1;
    ex.forEach((e, j) => { if (e.max && v(e) < Math.max(o.moveFrac * top, wobble) && (k < 0 || v(e) < v(ex[k]))) k = j; });
    if (k >= 0) { dropPeak(k); continue; }
    // A dip that stays above stopFrac of both neighbouring peaks is part of one move; so is a dip where the pose
    // does not dwell: over ±dwell s around it the movement went on by more than dwellFrac of what the slower
    // neighbouring move covers in that time (noise can dip the speed of a slow steady move; a turn or a hold returns
    // to, or stays at, one pose).
    let worst = 1;
    const W = Math.max(1, Math.round(o.dwell * fs));
    ex.forEach((e, j) => {
      if (e.max) return;
      const nb = [ex[j - 1], ex[j + 1]].filter(Boolean).map(v), slow = Math.min(...nb);
      if (!nb.length) return;
      let r = v(e) / slow / o.stopFrac;
      if (disp && nb.length === 2 && e.i - W >= 0 && e.i + W < L) r = Math.max(r, disp(lo + e.i - W, lo + e.i + W) / (slow * 2 * W / fs) / o.dwellFrac);
      if (r > worst) { worst = r; k = j; }
    });
    if (k >= 0) { dropDip(k); continue; }
    // a move that goes nowhere (between two dips) is a wobble
    if (disp) {
      const moves = [];
      ex.forEach((e, j) => { if (e.max && ex[j - 1] && ex[j + 1]) moves.push({ j, d: disp(lo + ex[j - 1].i, lo + ex[j + 1].i) }); });
      const far = Math.max(0, ...moves.map((m) => m.d));
      const small = moves.filter((m) => m.d < o.dispFrac * far).sort((a, b) => a.d - b.d)[0];
      if (small) { dropPeak(small.j); continue; }
    }
    break;
  }
  const stops = [];
  ex.forEach((e, j) => {
    if (e.max) return;
    const l = ex[j - 1], r = ex[j + 1];
    const m = e.i + (e.i > 0 && e.i < L - 1 ? parabolicOffset(s[e.i - 1], s[e.i], s[e.i + 1]) : 0);
    // still thresholds from each neighbouring move's own peak (an edge uses the other side's)
    const pl = l ? v(l) : NaN, pr = r ? v(r) : NaN;
    const thrL = Math.max(o.stillFrac * (l ? pl : pr), floor);
    const thrR = Math.max(o.stillFrac * (r ? pr : pl), floor);
    // The hold starts where the move before it slows under its threshold for good (it stays under for `still`
    // frames: a noise dip inside the move does not start it), and ends where the move after it passes its own
    // threshold after `still` frames under it (noise inside the hold cannot cut it).
    const still = Math.max(1, Math.round(0.75 * o.minHold * fs));
    let a = 0, openA = !l, b = L - 1, openB = !r;
    if (l) {
      a = NaN;
      const end = r ? r.i : L - 1;
      for (let i = l.i; i < e.i && !isNum(a); i++) {
        if (!(s[i] > thrL && s[i + 1] <= thrL)) continue;
        let k = i + 1;
        while (k < end && k - i <= still && s[k] <= thrL) k++;
        if (k - i > still || k >= end) a = i + (s[i] - thrL) / (s[i] - s[i + 1]);
      }
      if (!isNum(a)) a = s[e.i] <= thrL ? e.i : m;
    } else if (s[0] > thrL) { a = m; openA = false; }
    if (r) {
      b = NaN;
      const start = l ? l.i : 0;
      for (let i = r.i; i > e.i && !isNum(b); i--) {
        if (!(s[i] > thrR && s[i - 1] <= thrR)) continue;
        let k = i - 1;
        while (k > start && i - k <= still && s[k] <= thrR) k--;
        if (i - k > still || k <= start) b = i - (s[i] - thrR) / (s[i] - s[i - 1]);
      }
      if (!isNum(b)) b = s[e.i] <= thrR ? e.i : m;
    } else if (s[L - 1] > thrR) { b = m; openB = false; }
    if (!(b - a >= o.minHold * fs) && !openA && !openB) { a = m; b = m; }
    if (a > m) a = m;
    if (b < m) b = m;
    stops.push({ m: lo + m, a: lo + a, b: lo + b, openA, openB, peakL: pl, peakR: pr });
  });
  return stops;
}

/**
 * Phases of one rep along a movement coordinate p (start position low, far position high) with frame times t
 * (uneven frame times are fine). iFar: the far turning point; the frames should begin in the stop before the rep and
 * end in the stop after it (or at the turn into the next rep). noise: the speed of a still body (unit of p per s).
 * Returns null when the rep cannot be timed, else times (s) t0 (leaves the start), t1 / t2 (reaches / leaves the
 * far position), t3 (back at the start) with out = t1 − t0, hold = t2 − t1, back = t3 − t2, and the holds on the way
 * (mids: { t0, t1, dur, frac: how far out, 0 start … 1 far, way: 'out' | 'back' }).
 */
export function repTiming(t, p, iFar, o = PHASE_DEFAULTS, noise = 0) {
  const n = t.length;
  if (n < 6 || !(iFar > 0 && iFar < n - 1)) return null;
  // bridge glitch frames (NaN), then the speed by central differences on the frames' own times
  const q = Float64Array.from(p);
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!isNum(q[i])) continue;
    if (last >= 0 && i - last > 1) for (let k = last + 1; k < i; k++) q[k] = q[last] + (q[i] - q[last]) * (t[k] - t[last]) / (t[i] - t[last]);
    else if (last < 0) for (let k = 0; k < i; k++) q[k] = q[i];
    last = i;
  }
  if (last < 0) return null;
  for (let k = last + 1; k < n; k++) q[k] = q[last];
  const dts = [];
  for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const fs = 1 / median(dts);
  const sp = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    sp[i] = Math.abs(q[b] - q[a]) / (t[b] - t[a]);
  }
  const stops = findStops(sp, fs, o, { disp: (i, j) => Math.abs(meanAround(q, j) - meanAround(q, i)), noise, track: [q], times: t });
  // the far stop holds the far turning point (or is the nearest); the start and end are the stops around it
  let f = -1;
  stops.forEach((s, k) => {
    const d = iFar < s.a ? s.a - iFar : iFar > s.b ? iFar - s.b : 0;
    if (f < 0 || d < (iFar < stops[f].a ? stops[f].a - iFar : iFar > stops[f].b ? iFar - stops[f].b : 0)) f = k;
  });
  if (f <= 0 || f >= stops.length - 1) return null;
  // the start level: the lowest stop before the far one (the frames may begin in the previous rep's far hold)
  const level = (k) => q[Math.round(stops[k].m)];
  let pS = Infinity;
  for (let k = 0; k < f; k++) pS = Math.min(pS, level(k));
  const pF = level(f), range = pF - pS;
  if (!(range > 0)) return null;
  const frac = (s) => (q[Math.round(s.m)] - pS) / range;
  // start: the last stop before the far one that is back near the start position; end: the first one after it
  let s0 = -1, s1 = -1;
  for (let k = f - 1; k >= 0; k--) if (frac(stops[k]) < 0.3) { s0 = k; break; }
  for (let k = f + 1; k < stops.length; k++) if (frac(stops[k]) < 0.3) { s1 = k; break; }
  if (s0 < 0 || s1 < 0) return null;
  const T = (x) => at(t, x);
  const F = stops[f], A = stops[s0], B = stops[s1];
  const mids = [];
  for (let k = s0 + 1; k < s1; k++) {
    if (k === f) continue;
    const s = stops[k], dur = T(s.b) - T(s.a);
    if (dur >= o.minHold) mids.push({ t0: T(s.a), t1: T(s.b), dur, frac: frac(s), way: k < f ? 'out' : 'back' });
  }
  const r = { t0: T(A.b), t1: T(F.a), t2: T(F.b), t3: T(B.a), tFar: T(F.m), mids, startOpen: A.openA, endOpen: B.openB };
  r.out = r.t1 - r.t0;
  r.hold = r.t2 - r.t1;
  r.back = r.t3 - r.t2;
  return r;
}

// ---- Whole recordings: key positions from the stops of all reps ----

// Main components of the movement (power iteration with deflation on the covariance of the used channels).
function components(X, use, o) {
  const C = X.length, n = X[0].length;
  const S = Array.from({ length: C }, () => new Float64Array(C)), N = Array.from({ length: C }, () => new Float64Array(C));
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < C; a++) {
      const xa = X[a][i];
      if (!use[a] || !(xa === xa)) continue;
      for (let b = a; b < C; b++) { const xb = X[b][i]; if (use[b] && xb === xb) { S[a][b] += xa * xb; N[a][b]++; } }
    }
  }
  for (let a = 0; a < C; a++) for (let b = a; b < C; b++) S[b][a] = S[a][b] = N[a][b] ? S[a][b] / N[a][b] : 0;
  let trace = 0;
  for (let c = 0; c < C; c++) trace += S[c][c];
  const out = [];
  let got = 0;
  for (let k = 0; k < o.maxComponents && trace > 0; k++) {
    let u = Float64Array.from({ length: C }, (_, c) => (use[c] ? 1 + 0.1 * c : 0)), lambda = 0;
    for (let it = 0; it < 100; it++) {
      const w = new Float64Array(C);
      for (let a = 0; a < C; a++) for (let b = 0; b < C; b++) w[a] += S[a][b] * u[b];
      lambda = Math.hypot(...w);
      if (!(lambda > 0)) break;
      u = w.map((x) => x / lambda);
    }
    if (!(lambda > 0) || (k > 0 && lambda < 0.05 * trace)) break;
    out.push(u);
    got += lambda;
    for (let a = 0; a < C; a++) for (let b = 0; b < C; b++) S[a][b] -= lambda * u[a] * u[b];
    if (got >= o.explained * trace) break;
  }
  return out;
}

const keyOf = (path) => path.join('>');

/**
 * Key positions and phases of every rep in one set.
 * X: the set's channels (degrees, low-passed, may be mean-removed), w: channel weights (0 = unused), fs: samples
 * per second, means: what was removed from each channel (for absolute angles), noise: each channel's white noise σ
 * before the low-pass (degrees), fc: the zero-phase low-pass cutoff (Hz).
 * Returns null when no movement is found, else
 *   keys:  key positions, start first, then by distance from it: { id, pose: angle per channel, count, dist (RMS °
 *          from the start), frac (0 start … 1 far), spread (RMS ° between visits), at: [sample of each visit] }
 *   far:   id of the far position; path: the typical path of a rep (ids, start … start)
 *   reps:  { start, end (samples: leaves the start, back at the start), path, typical, phases: [{ kind: 'move',
 *          from, to, a, b } | { kind: 'hold', at, a, b }] (sample indices), out, hold, back, pause (s) }
 *   stops: every stop found ({ m, a, b, key: id or −1 for a stop that is not a key position })
 */
export function keyPositions(X, w, fs, { means = null, noise = null, fc = null, ...opts } = {}) {
  const o = { ...PHASE_DEFAULTS, ...opts };
  const C = X.length, n = X[0]?.length ?? 0;
  if (!C || n < 10) return null;
  const use = w.map((v) => v > 0);
  const U = components(X, use, o);
  if (!U.length) return null;
  // speed in the space of the main components (noise in the other directions left out)
  const proj = U.map((u) => {
    const q = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, miss = 0;
      for (let c = 0; c < C; c++) { if (!u[c]) continue; const x = X[c][i]; if (x === x) s += u[c] * x; else miss += u[c] * u[c]; }
      q[i] = miss > 0.3 ? NaN : s;
    }
    return q;
  });
  const sp = new Float64Array(n).fill(NaN);
  for (let i = 1; i < n - 1; i++) {
    let acc = 0;
    for (const q of proj) acc += ((q[i + 1] - q[i - 1]) * fs / 2) ** 2;
    sp[i] = Math.sqrt(acc);
  }
  // Speed of a still body: the channels' white noise σ through the zero-phase 2nd-order Butterworth (|H|⁴ =
  // 1 / (1 + (f/fc)⁴)²), differentiated: σv² = σ² · (2/fs) · (2π)² fc³ · π / (8√2), summed over the components.
  let noiseV = 0;
  if (noise && fc) {
    const gain = 2 * Math.PI * Math.sqrt((2 / fs) * fc ** 3 * Math.PI / (8 * Math.SQRT2));
    noiseV = gain * Math.sqrt(U.reduce((acc, u) => acc + u.reduce((s, uc, c) => s + uc * uc * (noise[c] || 0) ** 2, 0), 0));
  }
  const pose = (i) => {
    const k = Math.round(i);
    return X.map((x, c) => (use[c] ? x[k] + (means ? means[c] : 0) : NaN));
  };
  const dist = (P, Q) => {
    let s = 0, k = 0;
    for (let c = 0; c < C; c++) if (use[c] && isNum(P[c]) && isNum(Q[c])) { s += (P[c] - Q[c]) ** 2; k++; }
    return k ? Math.sqrt(s / k) : NaN;
  };
  // how far the movement went between two samples, in the same space as the speed
  const travel = (i, j) => Math.sqrt(proj.reduce((acc, q) => acc + (meanAround(q, j) - meanAround(q, i)) ** 2, 0));
  const stops = findStops(sp, fs, o, { disp: travel, noise: noiseV, track: proj });
  if (stops.length < 2) return null;
  // pose of each stop: the middle of its hold (the turn itself for a turn)
  for (const s of stops) s.pose = pose(s.openA ? s.b : s.openB ? s.a : (s.a + s.b) / 2);

  // group the stops by pose: each joins the nearest group within the tolerance, then once more with the final centres
  let range = 0;
  for (let i = 0; i < stops.length; i++) for (let j = i + 1; j < stops.length; j++) range = Math.max(range, dist(stops[i].pose, stops[j].pose) || 0);
  const tol = Math.max(6, o.keyTol * range);
  let groups = [];
  const centre = (g) => g.members[0].pose.map((_, c) => median(g.members.map((s) => s.pose[c])));
  const assign = () => {
    for (const s of stops) {
      let best = null, bd = Infinity;
      for (const g of groups) { const d = dist(s.pose, g.pose); if (d < bd) { bd = d; best = g; } }
      if (best && bd <= tol) best.members.push(s);
      else groups.push({ members: [s], pose: s.pose });
      s.group = bd <= tol ? best : groups[groups.length - 1];
    }
  };
  assign();
  for (let pass = 0; pass < 2; pass++) {
    for (const g of groups) g.pose = centre(g);
    groups = groups.map((g) => ({ pose: g.pose, members: [] }));
    assign();
    groups = groups.filter((g) => g.members.length);
  }
  // the start: where the set begins (the first stop of a group visited more than once, if there is one)
  const repeated = groups.filter((g) => g.members.length >= 2);
  const startG = (repeated.length ? stops.find((s) => repeated.includes(s.group)) : stops[0]).group;
  const reps0 = Math.max(1, startG.members.length - 1);
  // key positions: visited in enough reps; other stops are hesitations, part of the move they interrupt
  const keyGroups = groups.filter((g) => g === startG || g.members.length >= Math.max(1, Math.ceil(o.minKeyShare * reps0)));
  if (keyGroups.length < 2) return null;
  const dStart = (g) => dist(g.pose, startG.pose);
  keyGroups.sort((a, b) => dStart(a) - dStart(b));
  const farD = dStart(keyGroups[keyGroups.length - 1]);
  const keys = keyGroups.map((g, id) => {
    g.id = id;
    const spread = Math.sqrt(median(g.members.map((s) => dist(s.pose, g.pose) ** 2)));
    return {
      id, pose: g.pose, count: g.members.length, dist: dStart(g), frac: farD > 0 ? dStart(g) / farD : 0, spread,
      at: g.members.map((s) => s.m),
    };
  });
  for (const s of stops) s.key = keyGroups.includes(s.group) ? s.group.id : -1;
  const keyStops = stops.filter((s) => s.key >= 0);

  // reps: from one visit of the start to the next
  const sec = (x) => x / fs;
  const reps = [];
  for (let i = 0; i < keyStops.length; i++) {
    if (keyStops[i].key !== 0) continue;
    let j = i + 1;
    while (j < keyStops.length && keyStops[j].key !== 0) j++;
    if (j >= keyStops.length) break;
    if (j === i + 1) continue;   // two visits of the start in a row: no rep between them
    const seq = keyStops.slice(i, j + 1), path = seq.map((s) => s.key), phases = [];
    for (let k = 0; k < seq.length - 1; k++) {
      phases.push({ kind: 'move', from: seq[k].key, to: seq[k + 1].key, a: seq[k].b, b: seq[k + 1].a });
      if (k + 1 < seq.length - 1) phases.push({ kind: 'hold', at: seq[k + 1].key, a: seq[k + 1].a, b: seq[k + 1].b });
    }
    const farIdx = seq.findIndex((s) => s.key === keys.length - 1), F = seq[farIdx];
    const once = farIdx > 0 && seq.filter((s) => s.key === keys.length - 1).length === 1;
    const next = keyStops[j];
    reps.push({
      start: seq[0].b, end: next.a, turn: F ? (F.a + F.b) / 2 : NaN, path, phases,
      out: once ? sec(F.a - seq[0].b) : NaN, hold: once ? sec(F.b - F.a) : NaN, back: once ? sec(next.a - F.b) : NaN,
      pause: next.openB || j === keyStops.length - 1 ? NaN : sec(next.b - next.a),
      gap: seq.some((s, k) => k && (s.openA || seq[k - 1].openB)),
    });
    i = j - 1;
  }
  // the typical path: the most common one
  const tally = new Map();
  for (const r of reps) tally.set(keyOf(r.path), (tally.get(keyOf(r.path)) ?? 0) + 1);
  let path = null, most = 0;
  for (const r of reps) if (tally.get(keyOf(r.path)) > most) { most = tally.get(keyOf(r.path)); path = r.path; }
  for (const r of reps) r.typical = !!path && keyOf(r.path) === keyOf(path) && !r.gap;
  return {
    keys, far: keys.length - 1, path, reps,
    stops: stops.map((s) => ({ m: s.m, a: s.a, b: s.b, key: s.key })),
    components: U.length, speedNoise: noiseV, tolerance: tol,
  };
}

/** Per phase of the typical path: median duration (s), spread between reps, and the change over the set. */
export function phaseStats(kp, fs) {
  if (!kp?.path) return [];
  const reps = kp.reps.filter((r) => r.typical);
  if (!reps.length) return [];
  return reps[0].phases.map((ph, k) => {
    const d = reps.map((r) => (r.phases[k].b - r.phases[k].a) / fs);
    const med = median(d), q1 = quantile(d, 0.25), q3 = quantile(d, 0.75);
    let first = NaN, last = NaN, slope = NaN, se = NaN;
    if (d.length >= 4) {
      const xs = d.map((_, i) => i), mx = (d.length - 1) / 2, my = d.reduce((a, b) => a + b, 0) / d.length;
      let sxx = 0, sxy = 0;
      xs.forEach((x, i) => { sxx += (x - mx) ** 2; sxy += (x - mx) * (d[i] - my); });
      slope = sxy / sxx;
      const res = d.map((v, i) => v - my - slope * (i - mx));
      se = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / (d.length - 2) / sxx);
      first = my - slope * mx;
      last = my + slope * mx;
    }
    return { kind: ph.kind, from: ph.from, to: ph.to, at: ph.at, durations: d, median: med, q1, q3, first, last, slope, se };
  });
}
