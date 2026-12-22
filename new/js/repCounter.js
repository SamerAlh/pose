// js/repCounter.js
// Live repetition counter: counts every movement away from the start position and back while the frames arrive,
// for any exercise, so the count can be shown during the set. The timing engine (js/timing) analyses the whole
// recording afterwards and stays the reference; the Analysis view compares the two.
//
// How it counts. Each body side (shoulder, elbow, hip, knee and trunk angles) is counted on its own:
//   - the angles are cleaned: a jump faster than any exercise movement (a keypoint jumping elsewhere, left and right
//     mixed up) is held back, a running median removes single-frame glitches, a light low-pass the jitter;
//   - they are combined into one movement coordinate: their main direction of change over the last seconds (first
//     principal component), oriented so the start position is low (from where the set began); after a stop, a
//     movement in another direction starts it afresh from there (getting into position before the first rep, or
//     reps done from a position the side went to and holds: a held position would rule the coordinate);
//   - a rep is a swing out and back along it (zigzag rule): a turning point needs a swing of at least 15° (and six
//     times the coordinate's wobble while still), then a reversal of 35% of the typical swing, so hesitations and
//     noise do not make turning points; a turning point visited for less than 0.25 s is a glitch and is dropped;
//   - the rep is counted when its far turning point is confirmed, early on the way back.
// Reps of both sides that overlap in time are one rep (both sides moving together); separate in time, or moving the
// joints the opposite ways (one arm going out while the other comes back), they are separate reps (alternating
// sides), so a rep is always one single movement. A movement is judged on the first side's view and judged again on
// both views when the other side's view comes (when it did not count on the first); a view that could not be judged
// (unsure) gives way to the other side's view, judged on its own. A side that took the far position
// for the start (it sees the exercise's movement reversed) is turned round. Angles the model loses for a moment (an
// arm behind the body) are bridged: the position along the coordinate comes from the angles still seen. An angle not
// measured near a rep's start or far point, or over most of its way out, is lost for that rep: it is left out of the
// rep's fingerprint, and the other side's view fills it in when it saw it. A set ends after a rest at the start
// position (a hold at the far position does not end it).
// Count first, judge after. A rep is one movement out and back that belongs to a run of alike movements; every one
// counts. Judging says which exercise it belongs to, and grades it; it never takes a rep of the exercise off the
// count. (Three exceptions. Leaving the exercise: a movement that is not full, after a pause in the set's rhythm, counts
// only when the next rep follows in the rhythm: lowering the weights after the last rep is no rep. And a movement
// that is not full and much quicker at its far end than the reps: a lunge's step forward is no rep. And one that did
// not start back at the start position, far sooner after the last rep than the rhythm: that rep's far end again, a
// bounce or the keypoints dipping there.) A rep the sides
// did not find between two reps (two intervals apart) is looked for again along the exercise's movement, as the
// set's first reps are (see Exercises), and counts when it is that movement in the run's rhythm. Each movement is
// compared with the exercise's reference (its last full reps: which joints move, how far, from where). The same
// movement (the same joints in the same proportions, at least about a third of the reference: a twitch is no rep) is
// counted, and graded 'full' when it reaches 70% of the reference, started back at the start
// position, and the trunk and the joints that stay still did not move more; otherwise its grade says what was not
// full, with the cue ("go lower", "lower your arms fully", "keep your back straight", "keep your elbows still").
// No drifting. Only full reps shape the reference, so shallow reps cannot lower the bar they are graded against; and
// the reference follows the person, so a set could slide, a little per full rep, into half reps. Each exercise
// therefore also keeps its first full reps (the anchor: the median of its first five, fixed from then on): a full
// rep also reaches 70% of their movement, starts from their start position and keeps their trunk position. A rep
// below 85% of them, the second time in a row, gets a tip. Every counted rep carries how it compares with both (vs:
// its main joint's far and start angles, those of the first reps and of the last ones).
// Unclear reps. A rep with a main joint lost is judged on the joints seen when they carry most of the movement: it
// counts, marked unclear (its grade is the fault the joints seen show, else 'unclear', never 'full'), and does not
// shape the reference or the anchor. A rep whose far point was not measured (the model saw nothing near it, or the
// top of its swing had a gap: the last value seen is only a bound of its depth) is marked unclear too: only its start
// position is judged, as missing data is no evidence of a full rep. Counting reads what was measured (such a rep
// counts, and shapes the reference, as before); grading also whether it was enough. One that cannot be compared at all (its main joints lost) counts as an unclear
// rep during a set when its side followed the set's movement, swung about as far as its reps (70–180%) and is not
// implausibly close in time to one; otherwise it is not counted (unsure).
// Exercises. The first exercise starts when two alike movements are seen (a lone movement never counts: that keeps
// setup gestures out; nor does a lean of the trunk with every limb lost); they are compared on the joints both saw,
// when those carry most of both movements. When the two sides see the movement opposite ways, its start is taken to
// be the more extended position (where nearly every exercise starts), and the side that disagrees is turned. They
// count, and so do the movements waiting between them that belong to the run, and the ones waiting before them that
// are the same movement in the run's rhythm (the set's first reps, seen before the coordinate had settled on the
// movement); the first reps the sides did not find at all are looked for again in the frames kept, along the
// exercise's own movement, and count when they are that movement, in the run's rhythm. Another kind of movement
// starts a new exercise with its own count (two alike after a rest, three in the middle of a set, then counted
// together), or goes back to an earlier exercise when it is its movement.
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

// How alike two movement coordinates are (unit vectors over a side's angles; 0 where an angle was not used): their
// cosine on the angles both used, when those carry most of each. An angle the model loses for a while drops out of
// the coordinate, and that alone is no new movement. Otherwise the plain cosine.
function alike(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let c = 0; c < a.length; c++) if (a[c] && b[c]) { dot += a[c] * b[c]; na += a[c] ** 2; nb += b[c] ** 2; }
  if (na >= 0.5 && nb >= 0.5) return dot / Math.sqrt(na * nb);
  return a.reduce((s, x, c) => s + x * b[c], 0);
}

export const COUNTER_DEFAULTS = {
  // angles counted together: one group per body side (the trunk belongs to both)
  sides: { left: ['AL', 'EL', 'HL', 'KL', 'TL'], right: ['AR', 'ER', 'HR', 'KR', 'TR'] },
  // Keypoint confidences. Phone video gives lower scores than the lab recordings: an arm seen from the side or a
  // shoulder press scores 0.3–0.35 with its rhythm plainly in the angles (Mendeley dev: at 0.4 such an arm was left
  // out of the coordinate, and the side counted the noise of the hips and knees).
  confMin: 0.2,      // angles with a lower keypoint confidence are dropped, on a side in view (see confLimb)
  confUse: 0.4,      // an angle shapes the movement coordinate when its median confidence reaches this…
  confLimb: 0.3,     // … or this, when another angle of its side reaches confUse (the side is in view). On a side
                     // that is not, angles below this are dropped too: a side seen that poorly all over is the one
                     // turned away from the camera, its angles mostly the model's guesses (robust bench, 60–90°:
                     // using them cost exact counts)
  maxSpeed: 1200,    // °/s, a jump between two frames faster than any exercise movement starts a glitch…
  jumpMin: 20,       // °, … when it is also larger than this
  jumpHold: 0.3,     // s, a glitch lasting longer is taken as a real change of level
  medianSpan: 0.133, // s, the running median that removes single-frame glitches spans this much of the frame rate (at
                     // least 3 frames): 5 frames at 30 fps as before; 3 at 15 fps, where 5 frames spanned a third of a
                     // second, flattened quick reps and delayed the far point by 2 frames instead of 1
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
  // judging: every movement of the exercise counts; judging says which exercise it is and grades it ('full' or why not)
  refReps: 5,        // the reference: median fingerprint of this many last full reps (seen clearly)
  minCos: 0.8,       // same joints, proportions and directions (cosine of the joint changes)…
  sameMin: 0.35,     // … and a related size (along the reference), else it is another movement (a twitch is no rep)
  sameMax: 1.8,
  postureMax: 45,    // °, and the trunk at the start no further from the reference's (upright and lying differ)
  minDepth: 0.7,     // a full rep reaches this share of the reference movement (else graded 'further': "go lower")
  startTol: 10,      // °, and starts back at the start position within this…
  startFrac: 0.2,    // … or this share of the joint's movement (else 'return': "lower your arms fully")
  trunkTol: 15,      // °, the trunk may lean this much further than in the reference (else 'back')
  stillMax: 12,      // °, a joint moving less in the reference stays still…
  stillTol: 25,      // °, … and may not move more than this (else 'still')
  anchorReps: 5,     // the anchor: median fingerprint of the exercise's first full reps, fixed after this many
  anchorDepth: 0.7,  // a full rep reaches this share of the anchor's movement too (no sliding into half reps)
  driftWarn: 0.85,   // two counted reps in a row below this share of the anchor get a tip
  // joints lost for a rep (the model did not see them): left out of its fingerprint, the rest is judged
  lostNear: 0.2,     // s, a joint not measured this close to the rep's start or far point is lost (a held value would
                     // be off by about a tenth of the movement at most, well within the depth tolerance)…
  lostShare: 0.5,    // … and so is one not measured over more than this share of the way out (the model was guessing)
  seenMin: 0.6,      // a movement with joints lost is judged on the joints seen when they carry this share of it
  blindSwing: [0.7, 1.8],  // a movement whose main joints were lost is taken for a rep (unclear) when its swing on the
                           // side's coordinate is within these shares of the reps' typical swing (as deep as a full
                           // rep, minDepth, and no bigger than the same movement, sameMax: it cannot be graded)…
  blindGap: 0.5,     // … and it is no closer to one of them than this share of their typical time between reps
  minExercise: 25,   // °, the smallest movement that can start an exercise
  startReps: 2,      // alike movements that start an exercise (counted together once they match)…
  switchReps: 3,     // … or switch to another one in the middle of a set
  pairCos: 0.9,      // how alike they must be
  pairRatio: [0.75, 1.33],
  pendingFor: 20,    // s, unmatched movements are forgotten after this
  // reps the sides missed (the set's first ones, or one between two reps), looked for again along the exercise's
  // movement: a swing of at least this share of its reference movement (a first rep is often shallower; the judge
  // still wants the same movement, sameMin; 0.7 found 6 fewer reps for 8 fewer extras on MM-Fit dev)…
  lookDepth: 0.5,
  lookBack: [0.6, 1.5],   // … this many of the run's intervals from the next rep (MM-Fit dev: [0.75, 1.25] found
                          // 19 fewer reps for 10 fewer extras, [0.3, 1.7] 14 more for 18 more extras)
  // A movement of the exercise not as deep as a full rep (minDepth) that stays in its outer half for less than this
  // share of the time the last reps did is no rep: a lunge's step forward bends the knee a little, and quickly (MM-Fit
  // dev: 33 fewer extras for 2 more missed; 0.5 missed 3 more and removed no more extras)
  quickVisit: 0.4,
  // A movement not started back at the start position, its far point sooner than this share of the set's rhythm
  // after the last rep's, is that rep's far phase again (a bounce, keypoints dipping while a limb is hidden), no rep
  // (Mendeley tuning: 10 and 4 fewer extras on the two captures for 2 and 1 more missed; 0.3 removed 5 and 1, 0.5
  // missed 10 more)
  bounceGap: 0.4,
  // leaving the exercise: lowering the weights, standing up after the last rep move the same joints the same way, but
  // not as a full rep, and after a pause in the set's rhythm. A movement that is not full and comes after a pause
  // longer than this many of the set's typical intervals between reps (one missed rep leaves about 2; the rhythm
  // itself varies by less than a third) counts once the next rep of the exercise follows within that time.
  pauseGap: 1.7,
};

// Options for true 3D joint angles (js/angles3d.js, BlazePose's 3D landmarks), passed by the caller:
// createRepCounter(COUNTER_3D). Without them the counter is tuned for 2D angles (MoveNet) and stays so.
export const COUNTER_3D = {
  // BlazePose's 3D ranges are smaller than the 2D angles' (a curl's elbow about 60° against 140°), and a push-up
  // with the hands unseen at the bottom keeps only its trunk and shoulders: such a movement can start an exercise
  // from 20° (MM-Fit dev, bench/model3d-bench.js: push-ups 72 -> 62 missed, 141/63 -> 136/69 missed/extra;
  // Mendeley dev unchanged on all three captures)
  minExercise: 20,
};

// Glitch gate, running median, then two one-pole low-pass stages; time-aware, so an uneven frame rate is handled.
// Glitch gate: a jump between two frames faster than any exercise movement (a keypoint jumping elsewhere, left and
// right mixed up) holds the angle at its last value until a jump back ends the glitch, or until the new level has
// lasted jumpHold and is taken as real.
function createFilter(o) {
  let hist = [], s1 = NaN, s2 = NaN, lastValid = -Infinity, prev = NaN, prevT = -Infinity, glitch = null;
  let lastT = -Infinity, dts = [];   // the frame interval (median of the last ones), for the median's length
  const jumped = (v, t) => isNum(prev) && t - prevT <= o.maxHold
    && Math.abs(v - prev) > Math.max(o.jumpMin, o.maxSpeed * (t - prevT));
  return {
    reset() { hist = []; s1 = s2 = NaN; lastValid = -Infinity; prev = NaN; prevT = -Infinity; glitch = null; lastT = -Infinity; dts = []; },
    /** Cleaned value at time t; `fresh` is false while a missing value is bridged with the last one; raw: the value
     *  measured (NaN when missing or a glitch). */
    push(t, v) {
      if (t - lastT < o.maxHold) { dts.push(t - lastT); if (dts.length > 9) dts.shift(); }
      lastT = t;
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
      const fdt = median(dts);
      if (hist.length > (fdt > 0 ? Math.max(3, 1 + Math.round(o.medianSpan / fdt)) : 5)) hist.shift();
      const m = median(hist);
      if (!isNum(s2)) {
        // start from the median of a few frames, not from one possibly noisy frame
        if (hist.length < 3) return { v: NaN, fresh: false, raw: v };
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
  let turned = false;   // turned round by the judge (turn): the direction is the one given, from the first rep on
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

  // Was the far point of a rep measured, for angle c? Its extreme (buf[i0]) must have measurements close on both
  // sides: one at the edge of a stretch the model did not see (every angle lost, or this one) is only the last value
  // seen before the true far point, or the first after it: a lower bound of the rep's depth, which tells nothing of
  // whether the rep was full. Close: lostNear, and for a quick rep no more than 0.15 of the time it spent in its outer
  // half (visit: a gap of twice that around a smooth far point hides about 5% of its depth); but at least one and a
  // half of the frame interval (a low frame rate). The top of the swing (buf[i1…i2]: its top fifth, around the far
  // point) must also be measured with no gap longer than twice that: the extreme found can be a wobble just after a
  // gap that hid the true far point (the filter starting afresh after it), the frames before the gap as high.
  function bracketed(i0, c, visit = Infinity, i1 = i0, i2 = i0) {
    const dts = [];
    for (let i = Math.max(1, i0 - 8); i <= i0; i++) dts.push(buf[i].t - buf[i - 1].t);
    const lim = Math.max(Math.min(o.lostNear, 0.15 * visit), 1.5 * (median(dts) || 0)), t0 = buf[i0].t;
    let before = false, after = false;
    for (let i = i0 - 1; i >= 0 && buf[i].t >= t0 - lim && !before; i--) before = isNum(buf[i].raw[c]);
    for (let i = i0 + 1; i < buf.length && buf[i].t <= t0 + lim && !after; i++) after = isNum(buf[i].raw[c]);
    if (!before || !after) return false;
    let last = buf[Math.max(0, i1 - 1)].t;
    for (let i = Math.max(0, i1 - 1); i <= Math.min(buf.length - 1, i2 + 1); i++) {
      if (!isNum(buf[i].raw[c])) continue;
      if (buf[i].t - last > 2 * lim) return false;
      last = buf[i].t;
    }
    return buf[Math.min(buf.length - 1, i2 + 1)].t - last <= 2 * lim;
  }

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
  // The same once the side has reps, when it went out and stays there (it took the move into position for the way
  // out of a rep: the setup movements before the set count as the side's reps; or a hinge held for a row): then the
  // move is the one from its last start-side point, and the new movement must also leave the present coordinate (one
  // along it is the side's own movement, from a pause). A held position would otherwise rule the coordinate for as
  // long as it stays in the window, and hide the reps done from it (MM-Fit dev: about 90 reps, mostly rows, curls,
  // triceps extensions and lateral raises).
  function intoPosition(t) {
    const from = fresh ? rest : tpKind > 0 ? low : null;
    if (!from) return;
    const st = lastStill(t, 3), now = buf[buf.length - 1];
    if (!st || st === now || st.t <= Math.max(from.t, since) + 0.5) return;
    const d0 = [], d1 = [], u = [];
    for (let c = 0; c < C; c++) {
      if (!isNum(st.y[c]) || !isNum(from.y[c]) || !isNum(now.y[c])) continue;
      d0.push(from.y[c] - st.y[c]);
      d1.push(now.y[c] - st.y[c]);
      u.push(axis ? axis.u[c] : 0);
    }
    const n0 = Math.hypot(...d0), n1 = Math.hypot(...d1);
    if (n0 < o.minExercise || n1 < o.minSwing) return;
    if (Math.abs(d0.reduce((s, x, i) => s + x * d1[i], 0) / (n0 * n1)) >= 0.5) return;
    // once the set has begun, a movement along the coordinate is the set's own (from a pause at its start position)
    if (!fresh && !(Math.abs(u.reduce((s, x, i) => s + x * d1[i], 0)) < 0.5 * n1)) return;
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
    const used = new Uint8Array(C), mu = new Float64Array(C), vs = [], conf = [];
    for (let c = 0; c < C; c++) {
      const vals = [], confs = [];
      for (let i = i0; i < buf.length; i++) {
        if (buf[i].y[c] === buf[i].y[c]) { vals.push(buf[i].y[c]); confs.push(buf[i].c[c]); }
      }
      vs.push(vals);
      conf.push(median(confs));
    }
    // an angle seen less surely shapes the coordinate when the side is in view (another of its angles seen well)
    const confNeed = Math.max(...conf.filter(isNum)) >= o.confUse ? o.confLimb : o.confUse;
    for (let c = 0; c < C; c++) {
      const vals = vs[c];
      if (vals.length < 0.6 * n || conf[c] < confNeed) continue;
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
    const same = repU ? alike(u, repU) : 0, ref = fars.length < 2 ? rest : repLow ?? low;
    if ((fars.length >= 2 || turned) && Math.abs(same) >= 0.8) flip = same < 0;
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
    const likeChg = chgU ? Math.abs(alike(u, chgU)) >= 0.8 : false;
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
    // Each angle is lost for this rep when it was not measured near its start or its far point (its value there was
    // held from earlier, or is missing), or not over most of the way out (an arm behind the body, keypoints the model
    // guesses). A lost angle is left out of the fingerprint (NaN) and the judge decides on the angles seen; dips
    // shorter than that are bridged by the filter's hold and change nothing.
    const iSt = Math.max(0, indexOf(st.k)), seen = (i, c) => isNum(buf[i].raw[c]);
    const near = (i0, c) => {
      for (let i = i0; i >= 0 && buf[i].t >= buf[i0].t - o.lostNear; i--) if (seen(i, c)) return true;
      for (let i = i0 + 1; i < buf.length && buf[i].t <= buf[i0].t + o.lostNear; i++) if (seen(i, c)) return true;
      return false;
    };
    // the top fifth of the swing around the far point
    let iT = iExt, jT = iExt;
    while (iT > iA && dir * (pOf(buf[iT - 1]) - pTp) >= 0.8 * swing) iT--;
    while (jT < iB && dir * (pOf(buf[jT + 1]) - pTp) >= 0.8 * swing) jT++;
    const ys = {}, yf = {}, lost = [], farLost = [];
    for (let c = 0; c < C; c++) {
      let miss = 0;
      for (let i = iSt; i <= iExt; i++) if (!seen(i, c)) miss++;
      const gone = !near(iSt, c) || !near(iExt, c) || miss > o.lostShare * (iExt - iSt + 1);
      if (gone) lost.push(keys[c][0]);
      else if (!bracketed(iExt, c, b - a, iT, jT)) farLost.push(keys[c][0]);
      ys[keys[c][0]] = gone ? NaN : st.y[c];
      yf[keys[c][0]] = gone ? NaN : ext.y[c];
    }
    // its phases are timed once the way back is over (checkOpen), on frames from well before it left the start (the
    // turning point can sit in the slow start of the move) but after the previous rep's far point
    let w = iFrom;
    while (w > 0 && buf[w - 1].t >= from.t - 4 && buf[w - 1].k > lastFarK) w--;
    open = { kWin: buf[w].k, kFrom: from.k, kFar: ext.k, tFar: ext.t, readyT: NaN };
    lastFarK = ext.k;
    return {
      t: now.t, tFar: ext.t, tPeak: peakTime(iFrom, iA, iExt, dir), tStart: from.t, span: [a, Math.max(b, a + 0.05)],
      swing, size: A > 0 ? swing / A : 1, key: keys[main], from: from.y[main], to: ext.y[main], conf: median(confs),
      ys, yf, lost, farLost,
    };
  }

  // When the rep reached its far point. The live filter (running median, two low-pass stages) puts the extreme of the
  // cleaned angles about 0.13 s after it; counting keeps that time (tFar: all its rules were set on it), and the rep's
  // time is taken again from the measured angles without delay: the coordinate low-passed forwards and backwards
  // (zeroPhase) over the frames since the rep left the start, its maximum within the outer half (from iA on), refined
  // between frames by a parabola through it and its neighbours. Falls back to tFar when that cannot be done.
  function peakTime(iFrom, iA, iExt, dir) {
    const frames = buf.slice(iFrom), zp = zeroPhase(frames);
    if (!zp) return buf[iExt].t;
    let k = -1;
    for (let i = Math.max(1, iA - iFrom); i < frames.length - 1; i++) if (k < 0 || dir * zp.p[i] > dir * zp.p[k]) k = i;
    if (k < 1 || Math.abs(frames[k].t - buf[iExt].t) > 0.5) return buf[iExt].t;
    const y0 = dir * zp.p[k - 1], y1 = dir * zp.p[k], y2 = dir * zp.p[k + 1], den = y0 - 2 * y1 + y2;
    const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den)) : 0;
    return frames[k].t + d * (d < 0 ? frames[k].t - frames[k - 1].t : frames[k + 1].t - frames[k].t);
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
    turned = false;
    swings = [];
    fars = [];
  }

  return {
    push(t, angles, conf) {
      if (!(t > lastT)) return null;
      lastT = t;
      const y = new Float64Array(C), raw = new Float64Array(C), cc = new Float32Array(C);
      let freshAny = false;
      // the side is in view when one of its angles is given with confUse (confLimb)
      const inView = keys.some((k) => isNum(angles?.[k]) && !(conf?.[k] < o.confUse)), bar = inView ? o.confMin : o.confLimb;
      for (let c = 0; c < C; c++) {
        const v = angles?.[keys[c]], q = conf?.[keys[c]];
        const ok = isNum(v) && !(q < bar);
        const r = filters[c].push(t, ok ? v : NaN);
        y[c] = r.v;
        raw[c] = r.raw;   // measured in this frame (given with enough confidence, not a glitch), else NaN
        cc[c] = ok ? (isNum(q) ? q : 1) : 0;
        freshAny ||= r.fresh;
      }
      if (!freshAny) return null;   // nothing measured in this frame
      const s = { k: next++, t, y, raw, c: cc, p: NaN, v: -1 };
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
    // The side took the far position for the start (its direction came from a moment out of the start position: the
    // arm still curled when counting began). It is turned round: the coordinate points the other way from now on,
    // and the turning point just found, the start position in truth, is the start side.
    turn() {
      if (!axis || !repU) return;
      axis = { ...axis, u: axis.u.map((x) => -x) };
      repU = repU.map((x) => -x);
      chgU = null;
      turned = true;
      version++;
      tpKind = -tpKind;
      if (tpKind < 0) low = tp;
      open = null;   // its phases were timed from the wrong end
    },
    // The swings along a given movement (D: each joint's change, by joint letter) in the frames kept from tFrom to
    // tEnd: the set's first reps, looked for again once the exercise is known (the coordinate was still settling on
    // them). A swing rises at least `min` along the movement and comes back half of that; each is a candidate rep
    // with its fingerprint (a joint is lost when it was not measured near the swing's start or far point).
    swingsAlong(D, tFrom, tEnd, min) {
      const u = keys.map((k) => (isNum(D[k[0]]) ? D[k[0]] : 0)), n2 = u.reduce((s, x) => s + x * x, 0);
      const i0 = buf.findIndex((s) => s.t >= tFrom), out = [];
      if (!(n2 > 0) || i0 < 0) return out;
      const mu = keys.map((_, c) => median(buf.slice(i0).map((s) => s.y[c])));
      // degrees along the movement; with angles missing, the position that best fits the ones seen (as project)
      const ps = buf.map((s, i) => {
        if (i < i0 || s.bad) return NaN;
        let p = 0, seen = 0;
        for (let c = 0; c < C; c++) if (u[c] && isNum(s.y[c]) && isNum(mu[c])) { p += u[c] * (s.y[c] - mu[c]); seen += u[c] * u[c]; }
        return seen >= 0.5 * n2 ? (p * Math.sqrt(n2)) / seen : NaN;
      });
      const near = (k, c) => buf.some((s) => Math.abs(s.t - buf[k].t) <= o.lostNear && isNum(s.raw[c]));
      let lo = -1, hi = -1;   // the lowest point so far, and the highest after it
      for (let i = i0; i < buf.length && buf[i].t <= tEnd; i++) {
        const p = ps[i];
        if (!isNum(p)) continue;
        if (lo < 0 || p < ps[lo]) { lo = hi = i; continue; }
        if (p > ps[hi]) hi = i;
        const swing = ps[hi] - ps[lo];
        if (swing < min || ps[hi] - p < 0.5 * swing) continue;
        const ys = {}, yf = {}, lost = [], farLost = [];
        let main = 0;
        for (let c = 0; c < C; c++) {
          const j = keys[c][0], gone = !near(lo, c) || !near(hi, c);
          if (gone) lost.push(j);
          else if (!bracketed(hi, c)) farLost.push(j);
          ys[j] = gone ? NaN : buf[lo].y[c];
          yf[j] = gone ? NaN : buf[hi].y[c];
          if (Math.abs(u[c]) > Math.abs(u[main])) main = c;
        }
        out.push({
          t: buf[i].t, tFar: buf[hi].t, tStart: buf[lo].t, span: [buf[lo].t, buf[i].t], swing, size: 1, key: keys[main],
          from: buf[lo].y[main], to: buf[hi].y[main], conf: buf[hi].c[main], ys, yf, lost, farLost,
        });
        lo = hi = i;
      }
      return out;
    },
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

// ---- Judging: which exercise a movement belongs to, and its grade ----
// Each candidate rep (a swing out and back found by a side) has a fingerprint: every joint's angle at the start and
// at the far point (shoulder A, elbow E, hip H, knee K, trunk T; left and right alike, so alternating sides share
// one exercise; NaN for a joint lost in this rep). U marks the joints whose far point was not measured (their far
// angle is only a bound: see bracketed): such a rep counts like any other, but cannot be graded full. An exercise's
// reference is the median fingerprint of its last full reps.

const JOINTS = ['A', 'E', 'H', 'K', 'T'];
const NAMES = { A: 'shoulders', E: 'elbows', H: 'hips', K: 'knees', T: 'trunk' };

function fingerprint(ev) {
  const S = {}, F = {}, D = {}, U = {};
  for (const j of JOINTS) {
    S[j] = ev.ys?.[j];
    F[j] = ev.yf?.[j];
    D[j] = isNum(S[j]) && isNum(F[j]) ? F[j] - S[j] : NaN;
    if (ev.farLost?.includes(j) && isNum(D[j])) U[j] = true;
  }
  return { S, F, D, U };
}

function combine(list, how) {
  const out = { S: {}, F: {}, D: {} };
  for (const part of ['S', 'F']) for (const j of JOINTS) out[part][j] = how(list.map((fp) => fp[part][j]).filter(isNum));
  for (const j of JOINTS) out.D[j] = isNum(out.S[j]) && isNum(out.F[j]) ? out.F[j] - out.S[j] : NaN;
  return out;
}
const meanOf = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const size = (D) => Math.hypot(...JOINTS.map((j) => (isNum(D[j]) ? D[j] : 0)));
// the share of fp's movement carried by the joints other also saw
const carried = (fp, other) => Math.hypot(...JOINTS.map((j) => (isNum(fp.D[j]) && isNum(other.D[j]) ? fp.D[j] : 0))) / size(fp.D);

// the cosine of two movements' joint changes, on the joints both saw (0 when they share none)
function agree(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const j of JOINTS) {
    if (!isNum(a.D[j]) || !isNum(b.D[j])) continue;
    dot += a.D[j] * b.D[j]; na += a.D[j] ** 2; nb += b.D[j] ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
// a movement seen from its other end: the far position taken for the start
const reversed = (fp) => ({ S: fp.F, F: fp.S, D: Object.fromEntries(JOINTS.map((j) => [j, -fp.D[j]])) });

/** Two sides' views of one movement: each joint from the views that saw it (a joint lost on one side comes from the
 *  other). */
function mergeViews(a, b) {
  const out = { S: {}, F: {}, D: {}, U: {} };
  for (const j of JOINTS) {
    const v = [a, b].filter((fp) => isNum(fp.D[j]));
    // its far point was measured when one view measured it
    if (v.length && v.every((fp) => fp.U?.[j])) out.U[j] = true;
    out.S[j] = meanOf(v.map((fp) => fp.S[j]));
    out.F[j] = meanOf(v.map((fp) => fp.F[j]));
    out.D[j] = v.length ? out.F[j] - out.S[j] : NaN;
  }
  return out;
}

/** Is fp the reference's movement: the same joints, in the same proportions and directions, of a related size, from
 *  a like posture? all: the reference's main joints; key: those seen in fp; blind: it cannot be told, the main
 *  joints were lost. */
function compare(fp, ref, o) {
  const none = { same: false, cos: 0, ratio: 0 };
  const big = Math.max(0, ...JOINTS.map((j) => (isNum(ref.D[j]) ? Math.abs(ref.D[j]) : 0)));
  if (!big) return none;
  // a push-up against a wall and one on the floor move the arms alike: the posture tells them apart
  if (isNum(fp.S.T) && isNum(ref.S.T) && Math.abs(fp.S.T - ref.S.T) > o.postureMax) return none;
  // the main joints; one the model lost (an arm behind the body in a squat with the arms forward) does not stop the
  // judging when the joints seen carry most of the reference movement, else it cannot be judged
  const all = JOINTS.filter((j) => isNum(ref.D[j]) && Math.abs(ref.D[j]) >= 0.3 * big), key = all.filter((j) => isNum(fp.D[j]));
  const js = JOINTS.filter((j) => isNum(fp.D[j]) && isNum(ref.D[j]));
  if (!key.length || (key.length < all.length && carried(ref, fp) < o.seenMin)) return { ...none, blind: true, all, key };
  let dot = 0, nf = 0, nr = 0;
  for (const j of js) { dot += fp.D[j] * ref.D[j]; nf += fp.D[j] ** 2; nr += ref.D[j] ** 2; }
  const cos = nf && nr ? dot / Math.sqrt(nf * nr) : 0, ratio = nr ? dot / nr : 0;
  const main = key.reduce((a, j) => (Math.abs(ref.D[j]) > Math.abs(ref.D[a]) ? j : a));
  return { same: cos >= o.minCos && ratio >= o.sameMin && ratio <= o.sameMax, cos, ratio, all, key, main };
}

/** What keeps a movement of the right kind from being a full rep, or null when it is one (judged on the joints seen:
 *  cmp.key). Also tells two movements apart when an exercise starts. */
function fault(fp, ref, cmp, o) {
  // back at the start position before the rep (arms lowered, standing up fully…)
  let worst = null;
  for (const j of cmp.key) {
    const off = (fp.S[j] - ref.S[j]) * Math.sign(ref.D[j]), tol = Math.max(o.startTol, o.startFrac * Math.abs(ref.D[j]));
    if (off > tol && (!worst || off / tol > worst.x)) worst = { x: off / tol, j };
  }
  if (worst) return { cue: 'return', joint: worst.j, value: fp.S[worst.j], target: ref.S[worst.j] };
  // the rest is judged at the far point: no verdict when a main joint's far point was not measured
  if (cmp.all.some((j) => fp.U?.[j])) return null;
  // far enough
  const m = cmp.main;
  if (cmp.ratio < o.minDepth) return { cue: 'further', joint: m, value: fp.F[m], target: ref.F[m] };
  // the trunk leaning further than in the reference, unless the trunk is the movement
  if (m !== 'T' && isNum(fp.F.T) && !fp.U?.T && isNum(ref.F.T) && fp.F.T - ref.F.T > Math.max(o.trunkTol, 0.5 * Math.abs(ref.D.T || 0))) {
    return { cue: 'back', joint: 'T', value: fp.F.T, target: ref.F.T };
  }
  // a joint that stays still in the reference moving a lot
  for (const j of JOINTS) {
    if (j === 'T' || !isNum(fp.D[j]) || fp.U?.[j] || !isNum(ref.D[j])) continue;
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

/** What keeps a rep that is full against the last reps from being full against the exercise's first reps (the
 *  anchor): not back at their start position, not as far, the trunk leaning further. Null when it is full, or when
 *  the anchor's main joints were not seen in this rep (no verdict). */
function anchorFault(fp, anchor, o) {
  const cmp = compare(fp, anchor, o);
  return cmp.key?.length && !cmp.blind ? fault(fp, anchor, cmp, { ...o, minDepth: o.anchorDepth, stillTol: Infinity }) : null;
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
 * push returns an event or null: { kind: 'rep', n, exercise, newExercise, grade, cue, unclear, … } when a rep is
 * counted (several at once when an exercise starts: n jumps to 2 or 3), { kind: 'tempo', … } with a counted rep's
 * phases, { kind: 'set', … } when a set is over.
 */
export function createRepCounter(options = {}) {
  const o = { ...COUNTER_DEFAULTS, ...options };
  const sides = Object.entries(o.sides).map(([name, keys]) => ({ name, side: createSide(keys, o) }));
  let exercises = [], ex = null, sets = [], cur = [], pending = [], recent = [], lastT = -Infinity;
  let restartDue = false;   // the sides start afresh at the next still moment
  let held = null;   // a movement of the exercise after a pause, not full: counted if the next rep follows (pauseGap)
  let queue = [];   // events waiting for the next frames (a rep's phases, when a count came in the same frame)

  // The reference follows the person through the last full reps seen clearly only: a shallow rep or one with a
  // joint lost is counted, but does not move the bar it is graded against (until the exercise has a full rep, its
  // reps stand in).
  const refOf = (e) => combine(e.good.length ? e.good : e.reps.slice(-o.refReps).map((c) => c.fp), median);
  // both sides seen moving together in most recent reps: cues speak of both arms, knees…
  const plural = (e) => e.reps.slice(-5).filter((c) => c.sides.length > 1).length >= Math.ceil(Math.min(5, e.reps.length) / 2);

  // The other side's view of a movement already seen is the same movement: each joint comes from the sides that saw
  // it. A movement that could not be judged (unsure) is no movement to add to: the other side's view is judged on its
  // own, in its place. A rep counted unclear that the other side saw is graded again.
  function attach(name, ev) {
    for (let i = recent.length - 1; i >= 0; i--) {
      const r = recent[i];
      if (r.sides.includes(name)) continue;
      const overlap = Math.min(r.span[1], ev.span[1]) - Math.max(r.span[0], ev.span[0]);
      // views that move the joints both saw the opposite ways are two movements (alternating sides: one arm going
      // out while the other comes back, its side's start and far position taken the other way round)
      const same = overlap > 0.3 * Math.min(r.span[1] - r.span[0], ev.span[1] - ev.span[0]) && agree(r.fp, fingerprint(ev)) >= 0;
      if (r.status === 'unsure') {
        // the unsure view waits no more for a match: the other view stands for the movement (else both could count)
        if (same) pending = pending.filter((p) => p !== r);
        continue;
      }
      if (same) {
        r.sides.push(name);
        r.farBy[name] = ev.tFar;
        r.span = [Math.min(r.span[0], ev.span[0]), Math.max(r.span[1], ev.span[1])];
        r.swing = Math.max(r.swing, ev.swing);
        r.fp = mergeViews(r.fp, fingerprint(ev));
        r.lost = r.lost.filter((j) => ev.lost.includes(j));
        // the details come from the better-seen side
        if (ev.conf > r.conf) Object.assign(r, { key: ev.key, from: ev.from, to: ev.to, conf: ev.conf, tPeak: ev.tPeak ?? r.tPeak });
        if (r.status === 'counted' && r.unclear) regrade(r);
        return r;
      }
    }
    return null;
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

  // The grade of a rep of exercise e: 'full', else the first thing that kept it from being full, against the last
  // full reps (ref), then against the exercise's first ones (the anchor), so a set cannot slide into half reps; on
  // the joints seen. unclear: a main joint of the movement was lost, or its far point not measured (missing data is
  // no evidence of a full rep), so it cannot be told whether the rep was full: its grade is then 'unclear', or the
  // fault the joints seen show (with the far point not measured, only the start position is judged). Never 'full' by
  // default.
  function gradeOf(c, ref, anchor, e) {
    const cmp = compare(c.fp, ref, o), judged = cmp.key?.length > 0 && !cmp.blind;
    const unclear = !judged || cmp.all.some((j) => !isNum(c.fp.D[j]) || c.fp.U?.[j]);
    let f = judged ? fault(c.fp, ref, cmp, o) : null, against = ref;
    if (!f && anchor) { f = anchorFault(c.fp, anchor, o); against = anchor; }
    return {
      grade: f ? f.cue : unclear ? 'unclear' : 'full', unclear, cue: f ? cueText(f, against, plural(e)) : null,
      joint: f?.joint ?? null, value: f?.value ?? NaN, target: f?.target ?? NaN, drift: !!f && against !== ref,
    };
  }
  // a full rep seen clearly shapes the reference, and the anchor while it has fewer than anchorReps
  function learn(e, c) {
    if (c.learned) return;   // once per rep (a rep graded again when the other side's view comes)
    c.learned = true;
    e.good.push(c.fp);
    if (e.good.length > o.refReps) e.good.shift();
    if (e.first.length < o.anchorReps) { e.first.push(c.fp); e.anchor = combine(e.first, median); }
  }
  // a rep counted unclear, once the other side's view filled in its lost joints
  function regrade(r) {
    const e = exercises.find((x) => x.n === r.exercise), gm = gradeOf(measured(r), refOf(e), e.anchor, e);
    if (gm.unclear) return;
    Object.assign(r, gradeOf(r, refOf(e), e.anchor, e));
    // it shapes the reference when it is full on what was measured, and could not be judged on it before
    if (gm.grade === 'full' && r.mUnclear) learn(e, r);
    r.mUnclear = false;
  }
  // Counting reads what was measured, grading also whether it was enough: the rep with its far points taken as
  // measured (fp.U cleared). It decides what counts, and what shapes the reference the movements are compared with
  // (the reference stays a description of the movement; a rep with its far point unseen is not graded full, but its
  // fingerprint, a bound, is close enough to tell the movement); its grade comes from gradeOf on the rep itself.
  function measured(c) {
    return { ...c, fp: { ...c.fp, U: {} } };
  }

  // A movement of the current exercise: counted, whatever its grade.
  function countRep(c, ref, anchor) {
    const prev = cur[cur.length - 1];
    Object.assign(c, gradeOf(c, ref, anchor, ex));
    const gm = gradeOf(measured(c), ref, anchor, ex);
    c.mUnclear = gm.unclear;
    if (gm.grade === 'full') learn(ex, c);
    // how it compares: with the exercise's first reps (ratio: the share of their movement reached) and its last ones
    const a = ex.anchor;
    c.vs = null;
    if (a) {
      const m = mainJoint(a), avg = refOf(ex), cm = compare(c.fp, a, o);
      c.vs = {
        joint: m, far: c.fp.F[m], start: c.fp.S[m], ratio: cm.key?.length && !cm.blind ? cm.ratio : NaN,
        first: { far: a.F[m], start: a.S[m] }, avg: { far: avg.F[m], start: avg.S[m] },
      };
    }
    c.tip = c.vs?.ratio < o.driftWarn && prev?.vs?.ratio < o.driftWarn ? cueText({ cue: 'further', joint: c.vs.joint }, a, plural(ex)) : null;
    Object.assign(c, {
      kind: 'rep', status: 'counted', n: cur.length + 1, exercise: ex.n, set: ex.sets + 1,
      duration: prev ? c.tFar - prev.tFar : NaN,
      // when it was counted: later than its own time t for a rep counted together with others (a set's first reps, a
      // rep found again between two, a held one the next rep confirms), which the panel hears about only through state()
      countedAt: lastT,
    });
    cur.push(c);
    ex.reps.push(c);
    if (ex.reps.length > 20) ex.reps.shift();
    return c;
  }

  // A movement with main joints lost (an arm behind the body at the far point) cannot be graded on them, or not
  // compared at all. It is taken for one of a run of reps of the exercise when its side followed their movement (its
  // coordinate driven by one of the main joints), it swung about as far as they did on it, and it is not implausibly
  // close in time to one of them (the other side's view of one, a bounce), and the main joints it did show moved the
  // reference's way: one moving them the opposite way is the movement seen from its far end (a side that took the far
  // position for the start), half a rep off, and counting it counted most reps twice (Mendeley dev, a push-up filmed
  // at 45°: the far arm's shoulder going down while the near elbow straightened).
  function likeRep(c, cmp, reps, ref) {
    if (!cmp.all?.includes(c.key?.[0])) return false;
    // (the main joints it showed moving the opposite way: the movement seen from its far end, half a rep off)
    if (cmp.key?.length && !(cmp.key.reduce((a, j) => a + c.fp.D[j] * ref.D[j], 0) > 0)) return false;
    const ts = [...reps.map((r) => r.tFar), c.tFar].sort((a, b) => a - b);
    const gap = median(ts.slice(1).map((t, i) => t - ts[i])), swing = median(reps.map((r) => r.swing));
    return c.swing >= o.blindSwing[0] * swing && c.swing <= o.blindSwing[1] * swing
      && reps.every((r) => Math.abs(c.tFar - r.tFar) >= o.blindGap * gap);
  }
  // one that cannot be compared at all counts during a set (at least 2 reps, no rest since) when it is like its reps
  const blindRep = (c, cmp) => cur.length >= 2 && c.t - cur[cur.length - 1].t < o.rest && likeRep(c, cmp, cur.slice(-o.refReps), refOf(ex));

  // A movement of the exercise, counted, or held while it may be the person leaving the exercise (pauseGap): not a
  // full rep, after a pause in the set's rhythm. A held movement counts when the next rep follows in the rhythm (both
  // are counted then), and is forgotten otherwise.
  function countOrHold(c, ref, anchor) {
    if (held && c.tFar - held.tFar <= o.pauseGap * held.interval) {
      countRep(held, ref, anchor);
      if (held.timing) queueTempo(held);
    }
    held = null;
    let ts = cur.slice(-6).map((r) => r.tFar);
    const interval = median(ts.slice(1).map((t, i) => t - ts[i]));
    // A rep the sides missed since the last one (a turning point not confirmed, the coordinate turned towards a joint
    // the model lost for a moment): a swing of the exercise's movement in between, in the run's rhythm with the last
    // rep and well before this one (lookBack), the same movement (on the joints seen, as any rep of a set under way;
    // MM-Fit and Mendeley dev: requiring every joint seen found 1 and 3 fewer reps, for no fewer extras). It counts first.
    if (ts.length >= 2 && c.tFar - ts[ts.length - 1] > 2 * o.lookBack[0] * interval) {
      let prev = ts[ts.length - 1];
      for (const p of swingsOf(ref, prev + 0.5 * interval, c.tFar, interval)) {
        if (p.tFar - prev < o.lookBack[0] * interval || p.tFar - prev > o.lookBack[1] * interval) continue;
        if (!compare(p.fp, ref, o).same) continue;
        countRep(p, ref, anchor);
        prev = p.tFar;
      }
      ts = cur.slice(-6).map((r) => r.tFar);
    }
    // (whether it is full on what was measured: counting does not depend on the far point being measured, grading does)
    if (ts.length >= 3 && c.tFar - ts[ts.length - 1] > o.pauseGap * interval && gradeOf(measured(c), ref, anchor, ex).grade !== 'full') {
      held = Object.assign(c, { status: 'held', interval });
      return null;
    }
    return countRep(c, ref, anchor);
  }

  // a set's reps in numbers: full (graded full, seen clearly), unclear (counted, quality unknown: grade 'unclear'),
  // and the cues of the reps that were not full (full + unclear + cues.length = the count)
  const quality = (reps) => ({
    full: reps.filter((r) => r.grade === 'full').length, unclear: reps.filter((r) => r.grade === 'unclear').length,
    cues: reps.filter((r) => r.cue).map((r) => r.cue),
  });

  // the current set is over: kept when long enough, and announced with a 'set' event
  function closeSet() {
    if (ex && cur.length >= o.minSetReps) {
      sets.push({ exercise: ex.n, reps: cur });
      ex.sets++;
      queue.push(setEvent(ex, cur));
    }
    cur = [];
    held = null;
  }
  // A finished set: its exercise (number, the moving joints, the fingerprint of its movement), its reps with their
  // phases and grades, how many were full and the cues of the others. missed: the movements of the exercise that
  // did not count; none since every one counts (sets saved before 2026-12 have them: their attempts were count +
  // missed).
  function setEvent(e, reps) {
    const t0 = reps[0].tStart, t1 = reps[reps.length - 1].t;
    return {
      kind: 'set', exercise: e.n, set: e.sets, count: reps.length, label: exerciseLabel(refOf(e)), fp: refOf(e),
      start: t0, end: t1, ...quality(reps), missed: [],
      reps: reps.map((r) => ({
        t: r.tPeak ?? r.tFar, key: r.key, from: r.from, to: r.to, timing: r.timing ?? null, far: r.vs?.far, ratio: r.vs?.ratio, duration: r.duration,
        grade: r.grade, cue: r.cue, unclear: r.unclear,
      })),
      track: e.anchor ? { joint: mainJoint(e.anchor), first: { far: e.anchor.F[mainJoint(e.anchor)], start: e.anchor.S[mainJoint(e.anchor)] } } : null,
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

  // The swings of both sides along the movement of ref between tFrom and tEnd (lookDepth of it at least), oldest
  // first, ending lookBack[0] of the run's interval before tEnd; both sides' swings at the same time are one movement.
  function swingsOf(ref, tFrom, tEnd, gap) {
    const found = [];
    for (const { name, side } of sides) {
      for (const r of side.swingsAlong(ref.D, tFrom, tEnd, Math.max(o.minSwing, o.lookDepth * size(ref.D)))) {
        if (r.tFar > tEnd - o.lookBack[0] * gap) continue;
        const c = { ...r, sides: [name], farBy: { [name]: r.tFar }, fp: fingerprint(r) };
        const twin = found.find((f) => !f.sides.includes(name) && Math.abs(f.tFar - c.tFar) < 0.3 * gap);
        if (!twin) found.push(c);
        else Object.assign(twin, { sides: [...twin.sides, name], fp: mergeViews(twin.fp, c.fp), lost: twin.lost.filter((j) => c.lost.includes(j)) });
      }
    }
    return found.sort((a, b) => a.tFar - b.tFar);
  }

  // Movements that are alike, and not the current exercise: a new exercise (or back to an earlier one, when they are
  // its movement). They all count, graded against that exercise, or against each other for a new one; so do the
  // movements waiting between them that belong to the run: the same movement seen clearly (a shallow rep between the
  // first two full ones), or one with main joints lost that is like their reps.
  function startExercise(list) {
    const earlier = exercises.find((e) => e !== ex && list.every((c) => compare(c.fp, refOf(e), o).same));
    const ref = earlier ? refOf(earlier) : combine(list.map((c) => c.fp), median), anchor = earlier ? earlier.anchor : null;
    const t0 = list[0].tFar, t1 = list[list.length - 1].tFar;
    const inRun = (p) => {
      if (list.includes(p) || !(p.tFar > t0 && p.tFar < t1)) return false;
      const cmp = compare(p.fp, ref, o);
      return cmp.same && cmp.all.every((j) => isNum(p.fp.D[j])) ? true : (cmp.same || cmp.blind) && likeRep(p, cmp, list, ref);
    };
    list = [...list, ...pending.filter(inRun)].sort((a, b) => a.tFar - b.tFar);
    // The set's first reps, waiting before the ones that matched (they did not match each other: the coordinate was
    // still settling on the movement): the exercise's movement, each in the run's rhythm with the next (within a
    // quarter of its interval).
    const gap = median(list.slice(1).map((c, i) => c.tFar - list[i].tFar));
    let first = list[0].tFar;
    for (const p of pending.filter((q) => !list.includes(q) && q.tFar < first).sort((a, b) => b.tFar - a.tFar)) {
      if (first - p.tFar > 1.25 * gap) break;
      const cmp = compare(p.fp, ref, o);
      if (first - p.tFar < 0.75 * gap || !cmp.same || !cmp.all.every((j) => isNum(p.fp.D[j]))) continue;
      list.unshift(p);
      first = p.tFar;
    }
    // Before them, the reps the sides did not find (the coordinate still on the move into position, or on the mix of
    // that move and the first reps): found again along the exercise's own movement in the frames kept, each the same
    // movement seen clearly, in the run's rhythm with the next (lookBack), after the last rep counted.
    const lastOf = (reps) => (reps.length ? reps[reps.length - 1].tFar : -Infinity);
    const after = Math.max(lastOf(cur), ...sets.map((s) => lastOf(s.reps))) + 0.5 * gap;
    for (const p of swingsOf(ref, after, first, gap).reverse()) {
      if (first - p.tFar > o.lookBack[1] * gap) break;
      const cmp = compare(p.fp, ref, o);
      if (first - p.tFar < o.lookBack[0] * gap || !cmp.same || !cmp.all.every((j) => isNum(p.fp.D[j]))) continue;
      list.unshift(p);
      first = p.tFar;
    }
    closeSet();
    ex = earlier ?? { n: exercises.length + 1, reps: [], good: [], sets: 0, first: [], anchor: null };
    if (!earlier) exercises.push(ex);
    pending = [];
    let rep = null;
    for (const c of list) rep = countRep(c, ref, anchor);
    for (const c of list) if (c.timing) queueTempo(c);
    rep.newExercise = !earlier && exercises.length > 1;
    rep.backTo = !!earlier;
    return rep;
  }

  function judge(c) {
    let blind = false;
    if (ex) {
      // the exercise's movement counts, graded against its last full reps and its first ones
      const ref = refOf(ex), cmp = compare(c.fp, ref, o);
      // A shallow movement of the exercise, its outer half visited much more briefly than in the reps: a step or a
      // shift of the weight between reps (the knee bending a little as a lunge steps forward), no rep.
      const visit = (r) => r.span[1] - r.span[0];
      if (cmp.same && cmp.ratio < o.minDepth && cur.length >= 3 && visit(c) < o.quickVisit * median(cur.slice(-5).map(visit))) {
        c.status = 'quick';
        return null;
      }
      // A movement of the exercise that did not start back at the start position, its far point much sooner after
      // the last rep's than the set's rhythm: the last rep's far phase again (a bounce at the far end, or the
      // keypoints dipping there while a limb is hidden), no new rep.
      if (cmp.same && cur.length >= 2 && o.bounceGap > 0) {
        const last = cur.slice(-6), gap = median(last.slice(1).map((r, i) => r.tFar - last[i].tFar));
        if (c.tFar - cur[cur.length - 1].tFar < o.bounceGap * gap && fault(c.fp, ref, cmp, o)?.cue === 'return') {
          c.status = 'bounce';
          return null;
        }
      }
      if (cmp.same || (cmp.blind && blindRep(c, cmp))) { pending = []; return countOrHold(c, ref, ex.anchor); }
      // One side seeing the exercise's movement from its far end took the far position for the start: it is turned
      // round, and counts from its next rep on. The rep it saw is not counted: when both sides move together, the
      // other side counted it already (counting it at its far point, where this movement started, added more false
      // reps than it found).
      const rv = reversed(c.fp);
      if (c.sides.length === 1 && compare(rv, ref, o).same) {
        sides.find((s) => s.name === c.sides[0]).side.turn();
        c.status = 'turned';
        return null;
      }
      blind = !!cmp.blind;
    }
    // another movement (or one that cannot be told: unsure), perhaps the first reps of another exercise
    c.status = blind ? 'unsure' : 'other';
    // too small to start an exercise (one whose own driving joint was lost waits too: it may belong to a run)
    if (size(c.fp.D) < o.minExercise && !(c.lost.includes(c.key?.[0]) && c.swing >= o.minExercise)) return null;
    // nor can one with every limb joint lost: a lean of the trunk alone (the limbs out of the picture) tells no exercise
    if (!JOINTS.some((j) => j !== 'T' && isNum(c.fp.D[j]))) return null;
    pending = pending.filter((p) => c.t - p.t <= o.pendingFor);
    // during a set, a switch needs one more matching movement (a pick-up or two is not an exercise)
    const need = (cur.length && c.t - cur[cur.length - 1].t < o.rest ? o.switchReps : o.startReps) - 1;
    // alike: on the joints both saw, when those carry most of both movements
    const pair = { ...o, minCos: o.pairCos, sameMin: o.pairRatio[0], sameMax: o.pairRatio[1] };
    const mates = pending.filter((p) => {
      const cm = compare(c.fp, p.fp, pair);
      // (on what was measured: whether a far point was measured is for grading, not for counting)
      return cm.same && carried(c.fp, p.fp) >= o.seenMin && !fault({ ...c.fp, U: {} }, p.fp, cm, { ...o, minDepth: o.pairRatio[0] });
    });
    if (mates.length >= need) {
      // The other side saw this movement the other way round (a side took the far position for the start: an arm
      // still curled when counting began). Then the start is the more extended position, where nearly every exercise
      // starts (standing, the arms hanging or straight): when it is this side that has it the wrong way round, it is
      // turned, and its movements wait for its next ones instead of starting the exercise backwards.
      const flexion = (fp) => JOINTS.reduce((a, j) => a + (j !== 'T' && isNum(fp.D[j]) ? fp.D[j] : 0), 0);
      const other = c.sides.length === 1 && pending.find((p) => !p.sides.includes(c.sides[0]) && compare(reversed(p.fp), c.fp, pair).same);
      if (other && flexion(c.fp) < 0 && flexion(other.fp) > 0) {
        sides.find((s) => s.name === c.sides[0]).side.turn();
        c.status = 'turned';
        pending = pending.filter((p) => !(mates.includes(p) && p.sides.length === 1 && p.sides[0] === c.sides[0]));
        return null;
      }
      // all the alike movements waiting count (the first reps of the new exercise)
      return startExercise([...mates.slice(-(o.switchReps - 1)), c]);
    }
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
    queue = [];
    lastT = -Infinity;
    restartDue = false;
    held = null;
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
          if (!ev) continue;
          const into = attach(s.name, ev);
          if (into) {
            // a movement not counted on the first side's view alone is judged again on both views: the views of the
            // two sides can differ a lot (the far side half hidden), and the movements it is compared with are mostly
            // seen by both sides
            if (into.status === 'other') {
              pending = pending.filter((p) => p !== into);
              const r = judge(into);
              if (r && (!out || r.kind === 'rep')) out = r;
            }
            continue;
          }
          const c = {
            t: ev.t, tFar: ev.tFar, tPeak: ev.tPeak, tStart: ev.tStart, span: ev.span.slice(), sides: [s.name], farBy: { [s.name]: ev.tFar }, key: ev.key,
            from: ev.from, to: ev.to, conf: ev.conf, size: ev.size, swing: ev.swing, fp: fingerprint(ev), lost: ev.lost,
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
    /** What the live display needs: the current exercise and set (its reps: full, unclear and the cues of those not
     *  full), its reps per side, earlier sets and exercises. */
    state() {
      const only = (name) => cur.filter((r) => r.sides.length === 1 && r.sides[0] === name).length;
      const totals = new Map();
      for (const s of kept()) totals.set(s.exercise, (totals.get(s.exercise) ?? 0) + s.reps.length);
      const timed = [...cur].reverse().find((r) => r.timing);
      return {
        exercise: ex?.n ?? 0, label: ex ? exerciseLabel(refOf(ex)) : '', fp: ex ? refOf(ex) : null,
        tempo: timed ? { n: timed.n, ...timed.timing } : null,
        set: ex ? ex.sets + 1 : 1, count: cur.length, ...quality(cur), last: cur[cur.length - 1] ?? null,
        // the set's latest rep that was not full (its cue): one event per frame reaches the panel, so a rep counted
        // together with others is only seen here
        graded: [...cur].reverse().find((r) => r.cue) ?? null,
        bySide: Object.fromEntries(sides.map((s) => [s.name, only(s.name)])),
        done: sets.filter((s) => s.exercise === ex?.n).map((s) => s.reps.length),
        others: exercises.filter((e) => e !== ex && totals.get(e.n))
          .map((e) => ({ n: e.n, label: exerciseLabel(refOf(e)), total: totals.get(e.n) })),
        pending: pending.length, t: lastT,
        // the set's reps against the exercise's first reps: the main joint, its far and start angles then and now
        track: ex?.anchor ? {
          joint: mainJoint(ex.anchor), first: { far: ex.anchor.F[mainJoint(ex.anchor)], start: ex.anchor.S[mainJoint(ex.anchor)] },
          limit: o.anchorDepth, warn: o.driftWarn,
          reps: cur.map((r) => ({ n: r.n, far: r.vs?.far, start: r.vs?.start, ratio: r.vs?.ratio, duration: r.duration, tip: !!r.tip, grade: r.grade, unclear: r.unclear })),
        } : null,
      };
    },
    /** All kept sets (including the current one when it is long enough) with their reps and grades, by exercise, and
     *  the reps that were not full (notFull). */
    summary() {
      const all = kept();
      return {
        total: all.reduce((a, s) => a + s.reps.length, 0),
        sets: all.map((s) => ({
          exercise: s.exercise, start: s.reps[0].tStart, end: s.reps[s.reps.length - 1].t, count: s.reps.length, ...quality(s.reps),
          reps: s.reps.map((r) => ({
            t: r.tPeak ?? r.tFar, sides: r.sides, joint: r.key, from: r.from, to: r.to, size: r.size, grade: r.grade, cue: r.cue, unclear: r.unclear,
            timing: r.timing ? { out: r.timing.out, hold: r.timing.hold, back: r.timing.back, pauseBefore: r.timing.pauseBefore, mids: r.timing.mids } : null,
          })),
        })),
        exercises: exercises.map((e) => ({
          n: e.n, label: exerciseLabel(refOf(e)),
          total: all.filter((s) => s.exercise === e.n).reduce((a, s) => a + s.reps.length, 0),
        })).filter((e) => e.total > 0),
        notFull: all.flatMap((s) => s.reps.filter((r) => r.cue))
          .map((r) => ({ t: r.tFar, exercise: r.exercise, grade: r.grade, cue: r.cue, joint: r.joint, value: r.value, target: r.target })),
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
