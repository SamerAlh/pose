// js/repCounter.js
// Live repetition counter: counts every movement away from the start position and back while the frames arrive,
// for any exercise, so the count can be shown during the set. The timing engine (js/timing) analyses the whole
// recording afterwards and stays the reference; the Analysis view compares the two.
//
// How it counts. Each body side (shoulder, elbow, hip, knee and trunk angles) is counted on its own:
//   - the angles are cleaned: a jump faster than any exercise movement (a keypoint jumping elsewhere, left and right
//     mixed up) is held back, a running median removes single-frame glitches, a light low-pass the jitter;
//   - they are combined into one movement coordinate: their main direction of change over the last seconds (first
//     principal component), oriented so the start position is low (from where the set began);
//   - a rep is a swing out and back along it (zigzag rule): a turning point needs a swing of at least 15° (and six
//     times the coordinate's wobble while still), then a reversal of 35% of the typical swing, so hesitations and
//     noise do not make turning points; a turning point visited for less than 0.25 s is a glitch and is dropped;
//   - the rep is counted when its far turning point is confirmed, early on the way back.
// Reps of both sides that overlap in time are one rep (both sides moving together); separate in time they are
// separate reps (alternating sides), so a rep is always one single movement. Angles the model loses for a moment (an
// arm behind the body) are bridged: the position along the coordinate comes from the angles still seen; a side that
// lost its angles around a rep cannot fault it, so the other side's view decides. A set ends after a rest at the start
// position (a hold at the far position does not end it).
// Strict judging. Every movement is compared with the exercise's reference (its last accepted reps: which joints
// move, how far, from where). It counts only when it is the same movement, reaches 70% of the reference, started
// back at the start position, and the trunk and the joints that stay still did not move more; otherwise it is not
// counted and says why ("go lower", "lower your arms fully", "keep your back straight").
// No drifting. The last accepted reps follow the person, so judged against them alone a set could slide, a little
// per rep, into half reps. Each exercise therefore keeps its first reps (the anchor: the median of its first five
// counted reps, fixed from then on): a rep must also reach 70% of their movement, start from their start position
// and keep their trunk position. A rep below 85% of them still counts and, the second time in a row, gets a tip.
// Every counted rep carries how it compares with both (vs: its main joint's far and start angles, those of the
// first reps and of the last ones). The first exercise starts
// when two alike movements are seen (both then counted); another kind of movement starts a new exercise with its
// own count (two alike after a rest, three in the middle of a set), or goes back to an earlier exercise.
// Bench (bench/counter-bench.js, synthetic): see its header for the scenarios and results.
//
// Pure computation (no DOM): the same counter runs live, on a recording and in the bench.

import { repTiming, PHASE_DEFAULTS } from './timing/phases.js';
import { butter2Lowpass, filtfilt } from './timing/dsp.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function median(a) {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}

export const COUNTER_DEFAULTS = {
  // angles counted together: one group per body side (the trunk belongs to both)
  sides: { left: ['AL', 'EL', 'HL', 'KL', 'TL'], right: ['AR', 'ER', 'HR', 'KR', 'TR'] },
  confMin: 0.3,      // angles with a lower keypoint confidence are dropped
  confUse: 0.4,      // an angle shapes the movement coordinate only when its median confidence reaches this
  maxSpeed: 1200,    // °/s, a jump between two frames faster than any exercise movement starts a glitch…
  jumpMin: 20,       // °, … when it is also larger than this
  jumpHold: 0.3,     // s, a glitch lasting longer is taken as a real change of level
  medianOf: 5,       // frames in the running median that removes single-frame glitches
  cutoffHz: 4,       // two one-pole low-pass stages (about 80 ms delay)
  maxHold: 0.5,      // s, a gap up to this long keeps the last value; after a longer one the angle starts afresh
  minMove: 4,        // °, an angle moving less over the window (5–95% range) is left out of the coordinate
  minSwing: 15,      // °, the smallest rep, along the movement coordinate…
  noiseFactor: 6,    // … and at least this many times the coordinate's wobble while the person is still
  minStep: 6,        // °, the smallest reversal ever taken as a turning point
  turnFrac: 0.35,    // a turning point needs a reversal of this share of the typical swing
  minHalf: 0.25,     // s, a turning point whose outer half is visited for less is a glitch, not a movement
  minCoherence: 0.5, // the coordinate must carry this share of the angles' variance (one movement, not noise)
  minRep: 0.35,      // s, the shortest time between two reps of one side
  rest: 8,           // s at the start position that end a set
  maxIdle: 20,       // s without a rep that end a set anyway (a long hold, or nobody in view)
  minSetReps: 2,     // a set with fewer reps is not kept
  axisEvery: 0.25,   // s between updates of the movement coordinate
  window: [6, 20],   // s, the coordinate comes from the last 2.5 typical reps, within this range
  keep: 20,          // s of cleaned angles kept per side
  // judging (strict): a movement counts only when it matches the exercise's reference
  refReps: 5,        // the reference: median fingerprint of this many last accepted reps
  minCos: 0.8,       // same joints, proportions and directions (cosine of the joint changes)…
  sameMin: 0.35,     // … and a related size (along the reference), else it is another movement
  sameMax: 1.8,
  minDepth: 0.7,     // a rep must reach this share of the reference movement ("go lower")
  startTol: 10,      // °, and start back at the start position within this…
  startFrac: 0.2,    // … or this share of the joint's movement ("lower your arms fully")
  trunkTol: 15,      // °, the trunk may lean this much further than in the reference ("keep your back straight")
  stillMax: 12,      // °, a joint moving less in the reference stays still…
  stillTol: 25,      // °, … and may not move more than this
  anchorReps: 5,     // the anchor: median fingerprint of the exercise's first counted reps, fixed after this many
  anchorDepth: 0.7,  // a rep must reach this share of the anchor's movement too (no sliding into half reps)
  driftWarn: 0.85,   // two counted reps in a row below this share of the anchor get a tip
  minExercise: 25,   // °, the smallest movement that can start an exercise
  startReps: 2,      // alike movements that start an exercise (counted together once they match)…
  switchReps: 3,     // … or switch to another one in the middle of a set
  pairCos: 0.9,      // how alike they must be
  pairRatio: [0.75, 1.33],
  pendingFor: 20,    // s, unmatched movements are forgotten after this
};

// Glitch gate, running median, then two one-pole low-pass stages; time-aware, so an uneven frame rate is handled.
// Glitch gate: a jump between two frames faster than any exercise movement (a keypoint jumping elsewhere, left and
// right mixed up) holds the angle at its last value until a jump back ends the glitch, or until the new level has
// lasted jumpHold and is taken as real.
function createFilter(o) {
  let hist = [], s1 = NaN, s2 = NaN, lastValid = -Infinity, prev = NaN, prevT = -Infinity, glitch = null;
  const jumped = (v, t) => isNum(prev) && t - prevT <= o.maxHold
    && Math.abs(v - prev) > Math.max(o.jumpMin, o.maxSpeed * (t - prevT));
  return {
    reset() { hist = []; s1 = s2 = NaN; lastValid = -Infinity; prev = NaN; prevT = -Infinity; glitch = null; },
    /** Cleaned value at time t; `fresh` is false while a missing value is bridged with the last one; raw: the value
     *  measured (NaN when missing or a glitch). */
    push(t, v) {
      if (isNum(v)) {
        if (glitch) {
          if (jumped(v, t) && Math.sign(v - prev) !== glitch.sign) glitch = null;   // jumped back: over
          else if (t - glitch.t0 >= o.jumpHold) { glitch = null; hist = []; }       // lasted: a real new level
        } else if (jumped(v, t)) glitch = { t0: t, sign: Math.sign(v - prev) };
        prev = v;
        prevT = t;
        if (glitch) v = NaN;
      }
      if (!isNum(v)) return { v: t - lastValid <= o.maxHold ? s2 : NaN, fresh: false, raw: NaN };
      const dt = t - lastValid;
      if (!(dt <= o.maxHold)) { hist = []; s1 = s2 = NaN; }
      lastValid = t;
      hist.push(v);
      if (hist.length > o.medianOf) hist.shift();
      const m = median(hist);
      if (!isNum(s2)) {
        // start from the median of a few frames, not from one possibly noisy frame
        if (hist.length < Math.min(3, o.medianOf)) return { v: NaN, fresh: false, raw: v };
        s1 = s2 = m;
      } else {
        const a = 1 - Math.exp(-2 * Math.PI * o.cutoffHz * dt);
        s1 += a * (m - s1);
        s2 += a * (s1 - s2);
      }
      return { v: s2, fresh: true, raw: v };
    },
  };
}

// One body side: cleaned angles, the movement coordinate and the zigzag of its turning points.
function createSide(keys, o) {
  const C = keys.length, filters = keys.map(() => createFilter(o));
  let buf = [], next = 0, lastT = -Infinity;
  let axis = null, version = 0, axisT = -Infinity;
  // the coordinate and the start position of the last counted rep: a new movement takes its direction from them
  let repU = null, repLow = null, chgU = null;   // chgU: the coordinate of the last new movement
  // tp: last turning point (a frame of buf), tpKind −1 start side / +1 far side; low: last start-side point;
  // rest: the position when this set's counting began, which sets the direction until the first rep
  let tp = null, tpKind = -1, low = null, rest = null, fresh = true, swings = [], fars = [];
  let since = -Infinity;   // getting into position before the first rep: the coordinate only from this time on
  let wobble = 0;   // robust SD of the coordinate while still (keypoint jitter, sway), measured at rest only
  let vNoise = 0;   // RMS speed of the coordinate while still (for timing the phases)
  // the last rep, until its way back is over; then the job that times its phases (repTiming) waits in timings for the
  // counter, which runs it only when the rep has no timing yet (both sides usually see the same rep)
  let open = null, timings = [], lastFarK = -Infinity;

  // The position along the coordinate. With some angles missing (an arm behind the body, keypoints unsure), the
  // position that best fits the angles seen (least squares along the coordinate), when they carry at least half of it.
  function project(y) {
    if (!axis) return NaN;
    let p = 0, seen = 0;
    for (let c = 0; c < C; c++) {
      const u = axis.u[c];
      if (!u || !(y[c] === y[c])) continue;
      p += u * (y[c] - axis.mu[c]);
      seen += u * u;
    }
    return seen >= 0.5 ? p / seen : NaN;
  }
  // projection of a frame, cached until the coordinate changes; NaN for a frame dropped as a glitch
  const pOf = (s) => {
    if (s.bad) return NaN;
    if (s.v !== version) { s.v = version; s.p = project(s.y); }
    return s.p;
  };
  const indexOf = (k) => k - buf[0].k;

  // typical time between reps of this side (s)
  function interval() {
    const m = median(fars.slice(1).map((t, i) => t - fars[i]).slice(-5));
    return isNum(m) ? m : 3;
  }

  // Typical swing: the median of the last swings; for the turning-point threshold (`recent`) never more than the
  // range of the last 1.5 reps, so it follows smaller reps quickly (after a big unrelated movement, with fatigue).
  function typicalSwing(t, recent = true) {
    const med = median(swings);
    if (isNum(med) && !recent) return med;
    const from = t - Math.max(3, 1.5 * interval());
    let lo = Infinity, hi = -Infinity;
    for (let i = buf.length - 1; i >= 0 && buf[i].t >= from; i--) {
      const p = pOf(buf[i]);
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const range = hi > lo ? hi - lo : 0;
    return isNum(med) ? Math.min(med, range) : range;
  }

  // range of the coordinate over buf[i0…]
  function spread(i0) {
    let lo = Infinity, hi = -Infinity;
    for (let i = i0; i < buf.length; i++) {
      const p = project(buf[i].y);
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    return hi > lo ? hi - lo : 0;
  }

  // The newest frame ending 0.3 s in which no angle moved (within the last `back` seconds), or null.
  function lastStill(t, back) {
    for (let i = buf.length - 1; i >= 0 && buf[i].t >= t - back; i--) {
      let still = true, j = i;
      for (let c = 0; c < C && still; c++) {
        let lo = Infinity, hi = -Infinity;
        for (j = i; j >= 0 && buf[j].t >= buf[i].t - 0.3; j--) {
          const v = buf[j].y[c];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi - lo > o.minMove) still = false;
      }
      if (still && buf[i].t - buf[Math.max(0, j)].t >= 0.25) return buf[i];
    }
    return null;
  }

  // Getting into position before the first rep of a set (lifting the dumbbells to the shoulders for a press, hinging
  // forward for a row): a move that stops, then a movement in another direction (at least 60° away, in the space of
  // the angles). The set then starts from where it stopped, and only the movement from there shapes the coordinate
  // (the move into position would twist it, and the first rep would not show on it). Moving back where it came from
  // (the way back of a first rep held at its far position) or on in the same direction (a pause on the way out, or
  // a moment the keypoints were lost) is one movement, and changes nothing.
  function intoPosition(t) {
    if (!fresh || !rest) return;
    const st = lastStill(t, 3), now = buf[buf.length - 1];
    if (!st || st === now || st.t <= Math.max(rest.t, since) + 0.5) return;
    const d0 = [], d1 = [];
    for (let c = 0; c < C; c++) {
      if (!isNum(st.y[c]) || !isNum(rest.y[c]) || !isNum(now.y[c])) continue;
      d0.push(rest.y[c] - st.y[c]);
      d1.push(now.y[c] - st.y[c]);
    }
    const n0 = Math.hypot(...d0), n1 = Math.hypot(...d1);
    if (n0 < o.minExercise || n1 < o.minSwing) return;
    if (Math.abs(d0.reduce((s, x, i) => s + x * d1[i], 0) / (n0 * n1)) >= 0.5) return;
    tp = low = rest = st;
    tpKind = -1;
    since = st.t - 0.3;
    axis = null;
    version++;
  }

  // Movement coordinate: first principal component of the moving, well-seen angles over the window.
  function updateAxis(t) {
    intoPosition(t);
    const W = Math.min(o.window[1], Math.max(o.window[0], 2.5 * interval()));
    let i0 = buf.length;
    while (i0 > 0 && buf[i0 - 1].t >= Math.max(t - W, since)) i0--;
    const n = buf.length - i0;
    if (n < 10 || t - buf[i0].t < 1) return;   // at least a second of data
    const used = new Uint8Array(C), mu = new Float64Array(C);
    for (let c = 0; c < C; c++) {
      const vals = [], confs = [];
      for (let i = i0; i < buf.length; i++) {
        if (buf[i].y[c] === buf[i].y[c]) { vals.push(buf[i].y[c]); confs.push(buf[i].c[c]); }
      }
      if (vals.length < 0.6 * n || median(confs) < o.confUse) continue;
      vals.sort((a, b) => a - b);
      const q = (f) => vals[Math.round(f * (vals.length - 1))];
      if (q(0.95) - q(0.05) < o.minMove) continue;
      used[c] = 1;
      mu[c] = vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    if (!used.some(Boolean)) return;   // nothing moves (rest or a hold): keep the coordinate as it is
    const S = Array.from({ length: C }, () => new Float64Array(C)), N = Array.from({ length: C }, () => new Float64Array(C));
    for (let i = i0; i < buf.length; i++) {
      const y = buf[i].y;
      for (let a = 0; a < C; a++) {
        if (!used[a] || !(y[a] === y[a])) continue;
        const da = y[a] - mu[a];
        for (let b = a; b < C; b++) if (used[b] && y[b] === y[b]) { S[a][b] += da * (y[b] - mu[b]); N[a][b]++; }
      }
    }
    for (let a = 0; a < C; a++) for (let b = a; b < C; b++) S[b][a] = S[a][b] = N[a][b] ? S[a][b] / N[a][b] : 0;
    let u = Float64Array.from(S, (row, c) => (used[c] ? Math.sqrt(row[c]) : 0));
    let lambda = 0;
    for (let it = 0; it < 60; it++) {
      const v = new Float64Array(C);
      for (let a = 0; a < C; a++) for (let b = 0; b < C; b++) v[a] += S[a][b] * u[b];
      lambda = Math.hypot(...v);
      if (!(lambda > 0)) return;
      u = v.map((x) => x / lambda);
    }
    let trace = 0;
    for (let c = 0; c < C; c++) trace += S[c][c];
    // Direction: the start position is low. Until this side's second rep it is where the set began (a stray first
    // rep cannot fix a wrong direction); after that the same movement keeps its direction, and a new movement (the
    // coordinate no longer like the one of the last rep) takes it from the start position of the last rep. Handing
    // the direction on from one update to the next would carry a random one into a new movement while the
    // coordinate turns towards it.
    let flip = false;
    const same = repU ? u.reduce((s, x, c) => s + x * repU[c], 0) : 0, ref = fars.length < 2 ? rest : repLow ?? low;
    if (fars.length >= 2 && Math.abs(same) >= 0.8) flip = same < 0;
    else if (ref) {
      // the start position is at the low end of the range the movement covers (nearer its minimum than its
      // maximum); its side of the window's mean is no guide when the window is mostly a rest
      const proj = (y) => { let p = 0; for (let c = 0; c < C; c++) if (used[c] && y[c] === y[c]) p += u[c] * (y[c] - mu[c]); return p; };
      let lo = Infinity, hi = -Infinity;
      for (let i = i0; i < buf.length; i++) { const p = proj(buf[i].y); if (p < lo) lo = p; if (p > hi) hi = p; }
      const pr = proj(ref.y);
      flip = hi > lo ? hi - pr < pr - lo : pr > 0;
    }
    if (flip) u = u.map((x) => -x);
    axis = { u, mu, used, coherence: trace > 0 ? lambda / trace : 0 };
    // A new movement (another exercise): its turning points and typical swing start afresh, once, from where it
    // began (the last still moment, else its lowest point in the last seconds); the old movement's would hide or
    // halve its first reps.
    // (A real movement: at least minExercise along its coordinate; the noise of a rest is no new movement.)
    const likeChg = chgU ? Math.abs(u.reduce((s, x, c) => s + x * chgU[c], 0)) >= 0.8 : false;
    if (fars.length >= 2 && Math.abs(same) < 0.8 && !likeChg && axis.coherence >= o.minCoherence && spread(i0) >= o.minExercise) {
      chgU = u;
      swings = [];
      version++;
      let start = lastStill(t, Math.max(3, interval()));
      if (!start) {
        let best = Infinity;
        for (let i = buf.length - 1; i >= 0 && buf[i].t >= t - Math.max(2, interval()); i--) {
          const p = project(buf[i].y);
          if (isNum(p) && !buf[i].bad && p < best) { best = p; start = buf[i]; }
        }
      }
      // from a still moment, only the movement after it shapes the coordinate (a move into the starting position
      // before it would twist the coordinate, and the first reps would hardly show on it): the coordinate is made
      // again from there at the next update, which finds the new movement again
      if (start && start === lastStill(t, Math.max(3, interval())) && buf[i0].t < start.t - 0.4) {
        since = start.t - 0.3;
        tp = low = start;
        tpKind = -1;
        axis = null;
        chgU = null;
        return;
      }
      // the latest point near the bottom of the new movement before its first peak (a move into the starting
      // position, such as lifting the arms for a press, comes before it)
      if (start) {
        const i1 = indexOf(start.k), ps = [];
        for (let i = Math.max(0, i1); i < buf.length; i++) ps.push(project(buf[i].y));
        let iMax = 0, m = Infinity;
        ps.forEach((p, i) => { if (p > ps[iMax]) iMax = i; });
        for (let i = 0; i <= iMax; i++) if (ps[i] < m) m = ps[i];
        const tol = Math.max(2 * o.minMove, 0.15 * (ps[iMax] - m));
        for (let i = iMax; i >= 0; i--) if (ps[i] <= m + tol) { start = buf[Math.max(0, i1) + i]; break; }
        tp = low = start;
        tpKind = -1;
      }
    }
    version++;
    // before the first rep the start side is where the set began, unless the movement went below it
    if (fresh && tpKind < 0 && tp && rest && pOf(rest) < pOf(tp)) tp = low = rest;
    // While the person is still (the last 3 s move less than a rep): how much the coordinate wobbles, and, on the
    // start side, the start position is the present one (an old extreme frame is no base for the next swing).
    const recent = [];
    for (let i = buf.length - 1; i >= 0 && buf[i].t >= t - 3; i--) if (isNum(pOf(buf[i]))) recent.push(buf[i]);
    const vals = recent.map(pOf);
    if (vals.length >= 20 && Math.max(...vals) - Math.min(...vals) < o.minSwing) {
      const last2 = vals.slice(0, Math.ceil((2 / 3) * vals.length)), m = median(last2);
      const sd = 1.4826 * median(last2.map((v) => Math.abs(v - m)));
      wobble = wobble ? 0.8 * wobble + 0.2 * sd : sd;
      let vs = 0, vk = 0;
      for (let i = 1; i + 1 < recent.length; i++) {
        const dt = recent[i - 1].t - recent[i + 1].t;
        if (dt > 0) { vs += ((pOf(recent[i - 1]) - pOf(recent[i + 1])) / dt) ** 2; vk++; }
      }
      if (vk) vNoise = vNoise ? 0.8 * vNoise + 0.2 * Math.sqrt(vs / vk) : Math.sqrt(vs / vk);
      const last1 = recent.slice(0, Math.ceil(vals.length / 3)), m1 = median(last1.map(pOf));
      if (tp && tpKind < 0 && Math.abs(m1 - pOf(tp)) < 0.5 * o.minSwing) {   // still at the start, not holding out
        tp = low = last1.reduce((a, s) => (Math.abs(pOf(s) - m1) < Math.abs(pOf(a) - m1) ? s : a));
      }
    }
  }

  // Zigzag on the movement coordinate; returns a rep when a far turning point is confirmed.
  function step(now) {
    // a new start: from the oldest frame kept (a second ago, still), so a movement just beginning is not cut
    if (!tp) { tp = low = rest = buf[0]; tpKind = -1; return null; }
    if (!axis) return null;
    const pNow = pOf(now), pTp = pOf(tp);
    if (!isNum(pNow)) return null;
    const dir = -tpKind;   // +1: heading out to the far point, −1: heading back to the start side
    if (!isNum(pTp) || dir * (pNow - pTp) < 0) {   // the turning point moves along while the movement continues
      tp = now;
      if (tpKind < 0) low = now;
      return null;
    }
    const iFrom = Math.max(0, indexOf(tp.k));
    let ext = null, pExt = pTp;
    for (let i = iFrom + 1; i < buf.length; i++) {
      const p = pOf(buf[i]);
      if (dir * (p - pExt) > 0) { ext = buf[i]; pExt = p; }
    }
    // a turning point needs a rep-sized swing, then a reversal of part of the typical swing
    const swing = dir * (pExt - pTp);
    if (!ext || swing < Math.max(o.minSwing, o.noiseFactor * wobble)) return null;
    const A = typicalSwing(now.t);
    if (dir * (pExt - pNow) < Math.max(o.minStep, o.turnFrac * A)) return null;
    if (axis.coherence < o.minCoherence) return null;   // no single movement stands out of the noise
    // time spent in the outer half of the swing: a visit shorter than a real movement is a glitch, dropped
    const half = pTp + dir * 0.5 * swing, iExt = indexOf(ext.k);
    let iA = iExt, iB = buf.length - 1;
    for (let i = iExt - 1; i > iFrom && !(dir * (pOf(buf[i]) - half) < 0); i--) iA = i;
    for (let i = iExt + 1; i < buf.length; i++) if (dir * (pOf(buf[i]) - half) < 0) { iB = i - 1; break; }
    const a = buf[iA].t, b = iB < buf.length - 1 ? buf[iB + 1].t : now.t;
    if (b - a < o.minHalf) {
      for (let i = iA; i <= iB; i++) buf[i].bad = true;
      return null;
    }
    // the extreme is a turning point
    const from = tp;
    tp = ext;
    tpKind = dir;
    swings.push(swing);
    if (swings.length > 4) swings.shift();
    if (dir < 0) { low = ext; return null; }   // back on the start side: the rep was counted at its far point
    if (fars.length && ext.t - fars[fars.length - 1] < o.minRep) return null;
    fresh = false;
    repU = axis.u;
    repLow = from;
    chgU = null;
    fars.push(ext.t);
    if (fars.length > 8) fars.shift();
    // the angle that drives the coordinate, with its values at the start and at the far point
    let main = -1;
    for (let c = 0; c < C; c++) if (axis.used[c] && (main < 0 || Math.abs(axis.u[c]) > Math.abs(axis.u[main]))) main = c;
    const confs = [];
    for (let i = iFrom; i <= iExt; i++) confs.push(buf[i].c[main]);
    // every angle at the start and at the far point, by joint (A, E, H, K, T): the rep's fingerprint. The start is
    // the last moment at the low end before the movement rose to the far point: a turning point can lie anywhere on
    // a still stretch, and a move into the starting position (arms lifted for a press) can come after it.
    const tolS = Math.max(o.minMove, 0.1 * swing);
    let st = from;
    for (let i = iExt - 1; i > iFrom; i--) if (pOf(buf[i]) - pTp <= tolS) { st = buf[i]; break; }
    const ys = {}, yf = {};
    for (let c = 0; c < C; c++) { ys[keys[c][0]] = st.y[c]; yf[keys[c][0]] = ext.y[c]; }
    // were the angles that make the coordinate measured all along, from just before the start to the far point? A
    // side that lost them for a moment (an arm behind the body, keypoints unsure) may have missed where the rep began
    let unsure = false;
    for (let i = iExt; i >= 0 && buf[i].t >= from.t - 0.3 && !unsure; i--) {
      for (let c = 0; c < C; c++) if (axis.u[c] ** 2 >= 0.1 && !buf[i].f[c]) { unsure = true; break; }
    }
    // its phases are timed once the way back is over (checkOpen), on frames from well before it left the start (the
    // turning point can sit in the slow start of the move) but after the previous rep's far point
    let w = iFrom;
    while (w > 0 && buf[w - 1].t >= from.t - 4 && buf[w - 1].k > lastFarK) w--;
    open = { kWin: buf[w].k, kFrom: from.k, kFar: ext.k, tFar: ext.t, readyT: NaN };
    lastFarK = ext.k;
    return {
      t: now.t, tFar: ext.t, tStart: from.t, span: [a, Math.max(b, a + 0.05)],
      swing, size: A > 0 ? swing / A : 1, key: keys[main], from: from.y[main], to: ext.y[main], conf: median(confs),
      ys, yf, unsure,
    };
  }

  // The way back of the last rep is over when the zigzag turned at the start side (straight into the next rep), or
  // when the coordinate is back near the start position and has stayed still for a moment; its phases are then timed.
  function checkOpen(now) {
    if (!open) return;
    const i0 = indexOf(open.kWin), iFrom = indexOf(open.kFrom), iFar = indexOf(open.kFar);
    if (i0 < 0 || iFrom < 0 || now.t - open.tFar > o.maxIdle) { open = null; return; }
    let done = tpKind < 0 && !!tp && tp.k > open.kFar;
    // positions on the present coordinate (its centre moves as it is updated)
    const p = pOf(now), pA = pOf(buf[iFrom]), swing = pOf(buf[iFar]) - pA;
    if (!done && isNum(open.readyT)) done = now.t >= open.readyT + 0.3;   // some of the stop after it, for the low-pass
    else if (!done && isNum(p) && swing > 0 && p - pA <= 0.3 * swing) {
      let lo = Infinity, hi = -Infinity, span = 0;
      for (let i = buf.length - 1; i >= 0 && buf[i].t >= now.t - 0.3; i--) {
        const q = pOf(buf[i]);
        if (q < lo) lo = q;
        if (q > hi) hi = q;
        span = now.t - buf[i].t;
      }
      if (span >= 0.25 && hi - lo < Math.max(0.02 * swing, 3 * wobble, 1.5)) open.readyT = now.t;   // (the slow end of a smooth move is not still)
    }
    if (!done) return;
    const frames = buf.slice(i0), iF = iFar - i0;
    timings.push({
      tFarRep: open.tFar,
      run: () => {
        const zp = zeroPhase(frames);
        return repTiming(frames.map((f) => f.t), zp ? zp.p : frames.map(pOf), iF, PHASE_DEFAULTS, zp ? zp.noise : vNoise);
      },
    });
    open = null;
  }

  // The coordinate over past frames from the measured angles, low-passed forwards and backwards: a rep is timed after
  // it is over, so its coordinate need not lag (the live filter delays a turn more after a fast move than after a
  // slow one, which would shift time from the slow phase to the fast one). Single-frame glitches are removed by a
  // centred median first; the cutoff is 8 harmonics of the rep, within 2.5–12 Hz (as in the timing engine).
  // noise: the speed of a still body on this coordinate, from the angles' white noise (robust σ of what the low-pass
  // removed) through the low-pass and the derivative, as in the timing engine (phases.js keyPositions).
  function zeroPhase(frames) {
    const n = frames.length;
    if (!axis || n < 8) return null;
    const dts = [];
    for (let i = 1; i < n; i++) dts.push(frames[i].t - frames[i - 1].t);
    const fs = 1 / median(dts), T = frames[n - 1].t - frames[0].t;
    const fc = Math.min(Math.max(8 / Math.max(T, 0.5), 2.5), 12, 0.4 * fs);
    const coef = butter2Lowpass(fc, fs), pad = Math.max(9, Math.round(3 * fs / fc));
    const p = new Float64Array(n);
    let seen = 0, noise2 = 0;
    for (let c = 0; c < C; c++) {
      const u = axis.u[c];
      if (!u) continue;
      const x = new Float64Array(n), w = new Float64Array(5);
      for (let i = 0; i < n; i++) {
        let k = 0;
        for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) {
          const v = frames[j].raw[c];
          if (!(v === v)) continue;
          let at = k++;   // insertion sort into w[0…k)
          while (at > 0 && w[at - 1] > v) { w[at] = w[at - 1]; at--; }
          w[at] = v;
        }
        x[i] = !k ? NaN : k % 2 ? w[k >> 1] : 0.5 * (w[k / 2 - 1] + w[k / 2]);
      }
      let last = -1;
      for (let i = 0; i < n; i++) {
        if (!isNum(x[i])) continue;
        for (let k = last + 1; k < i; k++) x[k] = last < 0 ? x[i] : x[last] + (x[i] - x[last]) * (k - last) / (i - last);
        last = i;
      }
      if (last < 0) continue;
      for (let k = last + 1; k < n; k++) x[k] = x[last];
      const y = filtfilt(coef, x, pad), res = [];
      for (let i = 0; i < n; i++) {
        p[i] += u * (y[i] - axis.mu[c]);
        if (isNum(frames[i].raw[c])) res.push(Math.abs(frames[i].raw[c] - y[i]));
      }
      const sd = Math.max(1.4826 * median(res), 0.2);
      noise2 += u * u * sd * sd;
      seen += u * u;
    }
    const gain = 2 * Math.PI * Math.sqrt((2 / fs) * fc ** 3 * Math.PI / (8 * Math.SQRT2));
    return seen >= 0.7 ? { p, noise: gain * Math.sqrt(noise2) } : null;
  }

  function restart(keepS) {
    while (buf.length && buf[0].t < lastT - keepS) buf.shift();
    open = null;
    lastFarK = -Infinity;
    axis = repU = repLow = chgU = null;
    version++;
    axisT = -Infinity;
    tp = low = rest = null;
    tpKind = -1;
    since = -Infinity;
    fresh = true;
    swings = [];
    fars = [];
  }

  return {
    push(t, angles, conf) {
      if (!(t > lastT)) return null;
      lastT = t;
      const y = new Float64Array(C), raw = new Float64Array(C), cc = new Float32Array(C), f = new Uint8Array(C);
      let freshAny = false;
      for (let c = 0; c < C; c++) {
        const v = angles?.[keys[c]], q = conf?.[keys[c]];
        const ok = isNum(v) && !(q < o.confMin);
        const r = filters[c].push(t, ok ? v : NaN);
        y[c] = r.v;
        raw[c] = r.raw;
        cc[c] = ok ? (isNum(q) ? q : 1) : 0;
        f[c] = ok ? 1 : 0;   // given by the model in this frame, with enough confidence
        freshAny ||= r.fresh;
      }
      if (!freshAny) return null;   // nothing measured in this frame
      const s = { k: next++, t, y, raw, c: cc, f, p: NaN, v: -1 };
      buf.push(s);
      while (buf[0].t < t - o.keep) buf.shift();
      if (t - axisT >= o.axisEvery) { axisT = t; updateAxis(t); }
      const ev = step(s);
      checkOpen(s);
      return ev;
    },
    // how far out the side is now, as a share of its typical swing (0 at the start position)
    away() {
      if (!axis || !low || !buf.length || !fars.length) return 0;   // only a side with a rep in this set can hold
      const A = typicalSwing(lastT, false), p = pOf(buf[buf.length - 1]), p0 = pOf(low);
      return A >= o.minSwing && isNum(p) && isNum(p0) ? (p - p0) / A : 0;
    },
    // is any angle of this side moving (over the last second)?
    moving() {
      for (let c = 0; c < C; c++) {
        let lo = Infinity, hi = -Infinity;
        for (let i = buf.length - 1; i >= 0 && buf[i].t >= lastT - 1; i--) {
          const v = buf[i].y[c];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi - lo > 2 * o.minMove) return true;
      }
      return false;
    },
    /** A rep whose way back is over (oldest first): { tFarRep, run() → its phases or null }, or null. Run it in the
     *  same frame (it uses the present coordinate). */
    takeTiming: () => timings.shift() ?? null,
    // a new set: the coordinate and the turning points start over from the present position
    restart: () => restart(1),
    reset() {
      filters.forEach((f) => f.reset());
      buf = [];
      lastT = -Infinity;
      wobble = 0;
      vNoise = 0;
      timings = [];
      restart(0);
    },
  };
}

// ---- Judging: does a movement count, and for which exercise ----
// Each candidate rep (a swing out and back found by a side) has a fingerprint: every joint's angle at the start and
// at the far point (shoulder A, elbow E, hip H, knee K, trunk T; left and right alike, so alternating sides share
// one exercise). An exercise's reference is the median fingerprint of its last accepted reps.

const JOINTS = ['A', 'E', 'H', 'K', 'T'];
const NAMES = { A: 'shoulders', E: 'elbows', H: 'hips', K: 'knees', T: 'trunk' };

function fingerprint(ev) {
  const S = {}, F = {}, D = {};
  for (const j of JOINTS) {
    S[j] = ev.ys?.[j];
    F[j] = ev.yf?.[j];
    D[j] = isNum(S[j]) && isNum(F[j]) ? F[j] - S[j] : NaN;
  }
  return { S, F, D };
}

function combine(list, how) {
  const out = { S: {}, F: {}, D: {} };
  for (const part of ['S', 'F']) for (const j of JOINTS) out[part][j] = how(list.map((fp) => fp[part][j]).filter(isNum));
  for (const j of JOINTS) out.D[j] = isNum(out.S[j]) && isNum(out.F[j]) ? out.F[j] - out.S[j] : NaN;
  return out;
}
const meanOf = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const size = (D) => Math.hypot(...JOINTS.map((j) => (isNum(D[j]) ? D[j] : 0)));

/** Is fp the reference's movement: the same joints, in the same proportions and directions, of a related size? */
function compare(fp, ref, o) {
  const none = { same: false, cos: 0, ratio: 0 };
  const big = Math.max(0, ...JOINTS.map((j) => (isNum(ref.D[j]) ? Math.abs(ref.D[j]) : 0)));
  if (!big) return none;
  // the main joints; one the model lost for a moment (an arm behind the body in a squat with the arms forward) does
  // not stop the judging when the joints seen carry most of the reference movement, else it cannot be judged
  const all = JOINTS.filter((j) => isNum(ref.D[j]) && Math.abs(ref.D[j]) >= 0.3 * big), key = all.filter((j) => isNum(fp.D[j]));
  const js = JOINTS.filter((j) => isNum(fp.D[j]) && isNum(ref.D[j]));
  if (!key.length || (key.length < all.length && Math.hypot(...js.map((j) => ref.D[j])) < 0.6 * size(ref.D))) return none;
  let dot = 0, nf = 0, nr = 0;
  for (const j of js) { dot += fp.D[j] * ref.D[j]; nf += fp.D[j] ** 2; nr += ref.D[j] ** 2; }
  const cos = nf && nr ? dot / Math.sqrt(nf * nr) : 0, ratio = nr ? dot / nr : 0;
  const main = key.reduce((a, j) => (Math.abs(ref.D[j]) > Math.abs(ref.D[a]) ? j : a));
  return { same: cos >= o.minCos && ratio >= o.sameMin && ratio <= o.sameMax, cos, ratio, key, main };
}

/** What keeps a movement of the right kind from counting, or null when it counts. */
function fault(fp, ref, cmp, o) {
  // back at the start position before the rep (arms lowered, standing up fully…)
  let worst = null;
  for (const j of cmp.key) {
    const off = (fp.S[j] - ref.S[j]) * Math.sign(ref.D[j]), tol = Math.max(o.startTol, o.startFrac * Math.abs(ref.D[j]));
    if (off > tol && (!worst || off / tol > worst.x)) worst = { x: off / tol, j };
  }
  if (worst) return { cue: 'return', joint: worst.j, value: fp.S[worst.j], target: ref.S[worst.j] };
  // far enough
  const m = cmp.main;
  if (cmp.ratio < o.minDepth) return { cue: 'further', joint: m, value: fp.F[m], target: ref.F[m] };
  // the trunk leaning further than in the reference, unless the trunk is the movement
  if (m !== 'T' && isNum(fp.F.T) && isNum(ref.F.T) && fp.F.T - ref.F.T > Math.max(o.trunkTol, 0.5 * Math.abs(ref.D.T || 0))) {
    return { cue: 'back', joint: 'T', value: fp.F.T, target: ref.F.T };
  }
  // a joint that stays still in the reference moving a lot
  for (const j of JOINTS) {
    if (j === 'T' || !isNum(fp.D[j]) || !isNum(ref.D[j])) continue;
    if (Math.abs(ref.D[j]) < o.stillMax && Math.abs(fp.D[j]) > Math.max(o.stillTol, 2.5 * Math.abs(ref.D[j]))) {
      return { cue: 'still', joint: j, value: fp.D[j], target: ref.D[j] };
    }
  }
  return null;
}

/** The joint that moves most in a reference. */
function mainJoint(ref) {
  return JOINTS.reduce((a, j) => (isNum(ref.D[j]) && !(Math.abs(ref.D[j]) <= Math.abs(ref.D[a] ?? 0)) ? j : a), JOINTS[0]);
}

/** What keeps a rep that matches the last reps from counting against the exercise's first reps (the anchor): not
 *  back at their start position, not as far, the trunk leaning further. Null when it counts, or when the anchor's
 *  main joints were not seen in this rep (no verdict). */
function anchorFault(fp, anchor, o) {
  const cmp = compare(fp, anchor, o);
  return cmp.key ? fault(fp, anchor, cmp, { ...o, minDepth: o.anchorDepth, stillTol: Infinity }) : null;
}

// The words for a fault, from the joint and the reference's direction (clinical angles: flexion and elevation grow).
function cueText(f, ref, plural) {
  const pos = !(ref.D[f.joint] < 0), s = plural ? 's' : '';
  const down = (ref.D.K ?? 0) >= 30 || (ref.D.T ?? 0) >= 20;   // the body goes down (squat, lunge, hinge)
  const T = {
    return: {
      K: pos ? (ref.D.H >= 30 ? 'Stand up fully' : `Straighten your knee${s} fully`) : `Bend your knee${s} back fully`,
      H: pos ? (down ? 'Stand up straight' : `Lower your leg${s} fully`) : 'Lower your hips fully',
      A: pos ? `Lower your arm${s} fully` : `Raise your arm${s} back up`,
      E: pos ? `Straighten your arm${s} fully` : `Bend your elbow${s} back fully`,
      T: pos ? 'Stand up straight' : 'Bend forward again',
    },
    further: {
      K: pos ? 'Go lower' : `Straighten your knee${s} fully`,
      H: pos ? (down ? 'Go lower' : `Lift your leg${s} higher`) : 'Push your hips up fully',
      A: pos ? `Raise your arm${s} higher` : `Bring your arm${s} down fully`,
      E: pos ? `Bend your elbow${s} fully` : `Straighten your arm${s} fully`,
      T: pos ? 'Bend forward further' : 'Come up fully',
    },
    still: { A: `Keep your arm${s} still`, E: `Keep your elbow${s} still`, H: 'Keep your hips still', K: 'Keep your legs still' },
  };
  return f.cue === 'back' ? 'Keep your back straight' : T[f.cue][f.joint];
}

function exerciseLabel(ref) {
  const big = Math.max(0, ...JOINTS.map((j) => (isNum(ref.D[j]) ? Math.abs(ref.D[j]) : 0)));
  return JOINTS.filter((j) => isNum(ref.D[j]) && Math.abs(ref.D[j]) >= 0.5 * big)
    .sort((a, b) => Math.abs(ref.D[b]) - Math.abs(ref.D[a])).map((j) => NAMES[j]).join(' + ');
}

/**
 * Counter fed frame by frame: push(t, angles, conf) with t in seconds (the frame's own time), angles as
 * { AL, AR, … } in degrees (null when nobody was detected) and conf as { AL: score, … } (optional).
 * push returns an event or null: { kind: 'rep', n, exercise, newExercise, … } when a rep is counted (several at
 * once when an exercise starts: n jumps to 2 or 3), { kind: 'miss', cue, … } when a movement of the exercise does
 * not count and why.
 */
export function createRepCounter(options = {}) {
  const o = { ...COUNTER_DEFAULTS, ...options };
  const sides = Object.entries(o.sides).map(([name, keys]) => ({ name, side: createSide(keys, o) }));
  let exercises = [], ex = null, sets = [], cur = [], pending = [], recent = [], misses = [], lastT = -Infinity;
  let restartDue = false;   // the sides start afresh at the next still moment
  let queue = [];   // events waiting for the next frames (a rep's phases, when a count came in the same frame)

  const refOf = (e) => combine(e.reps.slice(-o.refReps).map((c) => c.fp), median);
  // both sides seen moving together in most recent reps: cues speak of both arms, knees…
  const plural = (e) => e.reps.slice(-5).filter((c) => c.sides.length > 1).length >= Math.ceil(Math.min(5, e.reps.length) / 2);

  // The other side's view of a movement already seen is the same movement. A view whose side lost sight of its
  // angles (unsure) adds nothing to the fingerprint, and one it could not judge is no movement to add to: the other
  // side's view is judged on its own.
  function attach(name, ev) {
    for (let i = recent.length - 1; i >= 0; i--) {
      const r = recent[i];
      if (r.sides.includes(name) || r.status === 'unsure') continue;
      const overlap = Math.min(r.span[1], ev.span[1]) - Math.max(r.span[0], ev.span[0]);
      if (overlap > 0.3 * Math.min(r.span[1] - r.span[0], ev.span[1] - ev.span[0])) {
        r.sides.push(name);
        r.farBy[name] = ev.tFar;
        r.span = [Math.min(r.span[0], ev.span[0]), Math.max(r.span[1], ev.span[1])];
        r.swing = Math.max(r.swing, ev.swing);
        if (r.unsure && !ev.unsure) { r.fp = fingerprint(ev); r.unsure = false; }
        else if (!ev.unsure) r.fp = combine([r.fp, fingerprint(ev)], meanOf);
        // the details come from the better-seen side
        if (ev.conf > r.conf) Object.assign(r, { key: ev.key, from: ev.from, to: ev.to, conf: ev.conf });
        return true;
      }
    }
    return false;
  }

  // A rep's phases, once its way back is over: kept with the rep (the first side to finish times it), and sent on
  // as a 'tempo' event when the rep counts. pauseBefore: since the set's previous rep came back.
  function noteTiming(name, job) {
    const c = [...recent].reverse().find((r) => r.farBy?.[name] === job.tFarRep);
    if (!c || c.timing) return;
    const tm = job.run();
    if (!tm) return;
    c.timing = tm;
    if (c.status === 'counted') queueTempo(c);
  }
  function queueTempo(c) {
    const i = cur.indexOf(c), prev = i > 0 ? cur[i - 1] : null, gap = prev?.timing ? c.timing.t0 - prev.timing.t3 : NaN;
    c.timing.pauseBefore = gap >= 0 && gap < o.rest ? gap : NaN;
    queue.push({ kind: 'tempo', n: c.n, exercise: c.exercise, set: c.set, timing: c.timing, rep: c });
  }

  function countRep(c) {
    const prev = cur[cur.length - 1];
    if (ex.first.length < o.anchorReps) { ex.first.push(c.fp); ex.anchor = combine(ex.first, median); }
    // how it compares: with the exercise's first reps (ratio: the share of their movement reached) and its last ones
    const a = ex.anchor, m = mainJoint(a), avg = ex.reps.length ? refOf(ex) : a, cm = compare(c.fp, a, o);
    c.vs = {
      joint: m, far: c.fp.F[m], start: c.fp.S[m], ratio: cm.key ? cm.ratio : NaN,
      first: { far: a.F[m], start: a.S[m] }, avg: { far: avg.F[m], start: avg.S[m] },
    };
    c.tip = c.vs.ratio < o.driftWarn && prev?.vs?.ratio < o.driftWarn ? cueText({ cue: 'further', joint: m }, a, plural(ex)) : null;
    Object.assign(c, {
      kind: 'rep', status: 'counted', n: cur.length + 1, exercise: ex.n, set: ex.sets + 1,
      duration: prev ? c.tFar - prev.tFar : NaN,
    });
    cur.push(c);
    ex.reps.push(c);
    if (ex.reps.length > 20) ex.reps.shift();
    return c;
  }

  // the current set is over: kept when long enough
  // the current set is over: kept when long enough, and announced with a 'set' event
  function closeSet() {
    if (ex && cur.length >= o.minSetReps) {
      sets.push({ exercise: ex.n, reps: cur });
      ex.sets++;
      queue.push(setEvent(ex, cur));
    }
    cur = [];
  }
  // A finished set: its exercise (number, the moving joints, the fingerprint of its movement), its reps with their
  // phases, and the movements of the exercise that did not count during it.
  function setEvent(e, reps) {
    const t0 = reps[0].tStart, t1 = reps[reps.length - 1].t;
    return {
      kind: 'set', exercise: e.n, set: e.sets, count: reps.length, label: exerciseLabel(refOf(e)), fp: refOf(e),
      start: t0, end: t1,
      reps: reps.map((r) => ({ t: r.tFar, key: r.key, from: r.from, to: r.to, timing: r.timing ?? null, far: r.vs?.far, ratio: r.vs?.ratio, duration: r.duration })),
      track: e.anchor ? { joint: mainJoint(e.anchor), first: { far: e.anchor.F[mainJoint(e.anchor)], start: e.anchor.S[mainJoint(e.anchor)] } } : null,
      missed: misses.filter((m) => m.exercise === e.n && m.tFar >= t0 - 1 && m.tFar <= t1 + 1).map((m) => m.cue),
    };
  }

  // After a rest the set is over, and the sides start afresh from the present position, once the person is still
  // and no other movement is under way (its first reps wait for a match: they and the sides' view of them are
  // kept). Starting afresh in the middle of a movement would take a point of it for the start position.
  function endSet() {
    closeSet();
    restartDue = true;
    restartIfStill();
  }
  function restartIfStill() {
    if (!restartDue || pending.some((p) => lastT - p.t < o.rest) || sides.some((s) => s.side.moving())) return;
    restartDue = false;
    pending = [];
    for (const s of sides) s.side.restart();
  }

  // Movements that are alike, and not the current exercise: a new exercise (or back to an earlier one).
  function startExercise(list) {
    const ok = (e) => list.every((c) => { const r = refOf(e), cm = compare(c.fp, r, o); return cm.same && !fault(c.fp, r, cm, o); });
    const earlier = exercises.find((e) => e !== ex && ok(e));
    closeSet();
    ex = earlier ?? { n: exercises.length + 1, reps: [], sets: 0, first: [], anchor: null };
    if (!earlier) exercises.push(ex);
    pending = [];
    let rep = null;
    for (const c of list) rep = countRep(c);
    for (const c of list) if (c.timing) queueTempo(c);
    rep.newExercise = !earlier && exercises.length > 1;
    rep.backTo = !!earlier;
    return rep;
  }

  function judge(c) {
    if (ex) {
      const ref = refOf(ex), cmp = compare(c.fp, ref, o);
      if (cmp.same) {
        // against the last reps, then against the first ones (the anchor), so a set cannot drift
        let f = fault(c.fp, ref, cmp, o), against = ref;
        if (!f && ex.anchor) { f = anchorFault(c.fp, ex.anchor, o); against = ex.anchor; }
        if (!f) { pending = []; return countRep(c); }
        // a side that lost sight of its angles around the rep cannot fault it (it may have missed where it began)
        if (c.unsure) { c.status = 'unsure'; return null; }
        const cue = cueText(f, against, plural(ex));
        Object.assign(c, { kind: 'miss', status: 'missed', exercise: ex.n, cue, fault: f.cue, joint: f.joint, value: f.value, target: f.target, drift: against !== ref });
        misses.push(c);
        if (misses.length > 200) misses.shift();
        return c;
      }
    }
    c.status = c.unsure ? 'unsure' : 'other';
    if (c.unsure || size(c.fp.D) < o.minExercise) return null;   // unsure, or too small to start an exercise
    pending = pending.filter((p) => c.t - p.t <= o.pendingFor);
    // during a set, a switch needs one more matching movement (a pick-up or two is not an exercise)
    const need = (cur.length && c.t - cur[cur.length - 1].t < o.rest ? o.switchReps : o.startReps) - 1;
    const mates = pending.filter((p) => {
      const cm = compare(c.fp, p.fp, { ...o, minCos: o.pairCos, sameMin: o.pairRatio[0], sameMax: o.pairRatio[1] });
      return cm.same && !fault(c.fp, p.fp, cm, { ...o, minDepth: o.pairRatio[0] });
    });
    // all the alike movements waiting count (the first reps of the new exercise)
    if (mates.length >= need) return startExercise([...mates.slice(-(o.switchReps - 1)), c]);
    pending.push(c);
    if (pending.length > 4) pending.shift();
    return null;
  }

  function reset() {
    exercises = [];
    ex = null;
    sets = [];
    cur = [];
    pending = [];
    recent = [];
    misses = [];
    queue = [];
    lastT = -Infinity;
    restartDue = false;
    for (const s of sides) s.side.reset();
  }

  const kept = () => [...sets, ...(ex && cur.length >= o.minSetReps ? [{ exercise: ex.n, reps: cur }] : [])];

  return {
    push(t, angles = null, conf = null) {
      if (!isNum(t)) return null;
      if (t < lastT - 0.5) reset();   // time jumped back (a looped video): start over
      if (!(t > lastT)) return null;
      lastT = t;
      let out = null;
      if (angles) {
        for (const s of sides) {
          const ev = s.side.push(t, angles, conf);
          for (let job = s.side.takeTiming(); job; job = s.side.takeTiming()) noteTiming(s.name, job);
          if (!ev || attach(s.name, ev)) continue;
          const c = {
            t: ev.t, tFar: ev.tFar, tStart: ev.tStart, span: ev.span.slice(), sides: [s.name], farBy: { [s.name]: ev.tFar }, key: ev.key,
            from: ev.from, to: ev.to, conf: ev.conf, size: ev.size, swing: ev.swing, fp: fingerprint(ev), unsure: ev.unsure,
          };
          recent.push(c);
          if (recent.length > 4) recent.shift();
          const r = judge(c);
          o.trace?.(c);   // debugging: every candidate movement with the judge's decision
          if (r && (!out || r.kind === 'rep')) out = r;
        }
      }
      restartIfStill();
      if (cur.length) {
        const idle = t - cur[cur.length - 1].t;
        // a hold at the far position does not end the set
        if ((idle >= o.rest && !sides.some((s) => s.side.away() > 0.5)) || idle >= o.maxIdle) endSet();
      }
      return out ?? queue.shift() ?? null;
    },
    /** End of the data: the current set is closed (kept when long enough). Returns the events still waiting (the
     *  last set's 'set' event among them). */
    finish() {
      if (cur.length) endSet();
      const out = queue;
      queue = [];
      return out;
    },
    reset,
    /** What the live display needs: the current exercise and set, its reps per side, earlier sets and exercises. */
    state() {
      const only = (name) => cur.filter((r) => r.sides.length === 1 && r.sides[0] === name).length;
      const totals = new Map();
      for (const s of kept()) totals.set(s.exercise, (totals.get(s.exercise) ?? 0) + s.reps.length);
      const timed = [...cur].reverse().find((r) => r.timing);
      return {
        exercise: ex?.n ?? 0, label: ex ? exerciseLabel(refOf(ex)) : '', fp: ex ? refOf(ex) : null,
        tempo: timed ? { n: timed.n, ...timed.timing } : null,
        set: ex ? ex.sets + 1 : 1, count: cur.length, last: cur[cur.length - 1] ?? null,
        bySide: Object.fromEntries(sides.map((s) => [s.name, only(s.name)])),
        done: sets.filter((s) => s.exercise === ex?.n).map((s) => s.reps.length),
        others: exercises.filter((e) => e !== ex && totals.get(e.n))
          .map((e) => ({ n: e.n, label: exerciseLabel(refOf(e)), total: totals.get(e.n) })),
        miss: misses[misses.length - 1] ?? null, pending: pending.length, t: lastT,
        // the set's reps against the exercise's first reps: the main joint, its far and start angles then and now
        track: ex?.anchor ? {
          joint: mainJoint(ex.anchor), first: { far: ex.anchor.F[mainJoint(ex.anchor)], start: ex.anchor.S[mainJoint(ex.anchor)] },
          limit: o.anchorDepth, warn: o.driftWarn,
          reps: cur.map((r) => ({ n: r.n, far: r.vs?.far, start: r.vs?.start, ratio: r.vs?.ratio, duration: r.duration, tip: !!r.tip })),
        } : null,
      };
    },
    /** All kept sets (including the current one when it is long enough), by exercise, and the movements not counted. */
    summary() {
      const all = kept();
      return {
        total: all.reduce((a, s) => a + s.reps.length, 0),
        sets: all.map((s) => ({
          exercise: s.exercise, start: s.reps[0].tStart, end: s.reps[s.reps.length - 1].t, count: s.reps.length,
          reps: s.reps.map((r) => ({
            t: r.tFar, sides: r.sides, joint: r.key, from: r.from, to: r.to, size: r.size,
            timing: r.timing ? { out: r.timing.out, hold: r.timing.hold, back: r.timing.back, pauseBefore: r.timing.pauseBefore, mids: r.timing.mids } : null,
          })),
        })),
        exercises: exercises.map((e) => ({
          n: e.n, label: exerciseLabel(refOf(e)),
          total: all.filter((s) => s.exercise === e.n).reduce((a, s) => a + s.reps.length, 0),
        })).filter((e) => e.total > 0),
        missed: misses.map((m) => ({ t: m.tFar, exercise: m.exercise, cue: m.cue, joint: m.joint, value: m.value, target: m.target })),
      };
    },
  };
}

/** The counter run over recorded rows ({ t, AL…TR [, AL_conf…] }), exactly as it runs live. */
export function countReps(rows, options = {}) {
  const counter = createRepCounter(options);
  const keys = [...new Set(Object.values(options.sides ?? COUNTER_DEFAULTS.sides).flat())];
  for (const r of rows) {
    const conf = {};
    for (const k of keys) if (isNum(r[`${k}_conf`])) conf[k] = r[`${k}_conf`];
    counter.push(r.t, keys.some((k) => isNum(r[k])) ? r : null, conf);
  }
  counter.finish();
  return counter.summary();
}
