// js/calibration.js
// View calibration and correction. 2D angles are exact only when the movement plane faces the camera; turned by
// `offset` degrees, the plane's horizontal axis looks shortened by c = cos(offset) (the vertical stays, with a level
// camera), which distorts joint angles by up to 8° at 30° and 20° at 45° (bench/angles-bench.js). Stretching image
// x by 1/c undoes it, so the correction only needs the body's turn:
//   - from its widths: (shoulder + hip width) / trunk length shrinks with the turn by cos(yaw). The person's own
//     value facing the camera comes from a short standing calibration; without it, average proportions are used.
//   - estimateView: from segment lengths changing during the movement (bones keep their length). Perspective biases
//     it at normal distances, so the app uses the widths; kept for comparison in the bench.
// Bench, mean range-of-motion error at 0–60° off the plane: no correction 9.4°, with the calibrated correction 1.9°.
// Further turned, or without a calibration, the depth correction (planePose) uses how much each limb looks shortened.

import { W_FRONT_DEFAULT, viewOffset, scaleErrorBound } from './quality.js';

// limb segments only: the trunk side line also carries the shoulder-to-hip width difference, which is not in the plane
const SEGMENTS = [
  ['left_hip', 'left_knee'], ['left_knee', 'left_ankle'], ['right_hip', 'right_knee'], ['right_knee', 'right_ankle'],
  ['left_shoulder', 'left_elbow'], ['left_elbow', 'left_wrist'], ['right_shoulder', 'right_elbow'], ['right_elbow', 'right_wrist'],
];

const DEG = 180 / Math.PI;
// Corrections apply between MIN_CORRECT (below it the view adds well under 0.5°) and MAX_CORRECT: further turned,
// the stretch amplifies keypoint noise and what is left of the view uncertainty too much. Up to these limits the
// correction beat no correction in every bench case (bench/angles-bench.js).
const MIN_CORRECT = 5, MAX_CORRECT = { calibrated: 70, average: 60 };
// 1-SD relative uncertainty of the width ratio facing the camera: a calibration's repeatability, or how much
// individual proportions vary around the average
const RATIO_SD = { calibrated: 0.02, average: 0.08 };
// Perspective: in a turned view, limbs moving toward or away from the camera grow or shrink, which the stretch does
// not undo. About 10° × sin(offset) for a body filling 60% of the frame height (bench at 3.5 m), more when closer.
const PERSPECTIVE_DEG = 16;   // per unit of the body's share of the frame
// Depth correction (planePose): what is left besides perspective, × sin⁶(offset): limbs pointing almost straight at
// the camera barely shorten, so their small swings are not seen (bench: a curl filmed from the front, ~35°; knees,
// hips and arm raises stay under ~10°)
const DEPTH_DEG = 30;
// planePose noise handling (bench/angles-bench.js for the angles, bench/robust-bench.js for rep counting; still
// joints are the hard part: a limb pointing across the view barely changes length, so jitter reads as a turn):
//   FLOOR    – soft threshold on the length estimate, × L × the segment's noise;
//   INFLATE  – the length estimate's variance counts its value less that much jitter inflation (2 L σ each), so an
//              estimate jitter made large does not also claim to be precise;
//   SHRINK   – an estimate must stand out by this many SDs of its uncertainty to be kept whole (it fades as r⁴/(1+r⁴));
//   DEAD     – uncertainty up to this share of L is left alone, so a well-seen small swing (a curl's 10° upper arm,
//              side-on) is not flattened;
//   LOW_CONF – segments whose noise is this many times that of confident keypoints (a hidden far side) keep the
//              stretch alone, as before the depth correction: their lengths are too unsure to help.
// With these, still joints jitter less than half as much as without (knees ±4–6° facing the camera, not ±12°), rep
// counts are at least as exact as with the stretch alone from every view, and ranges of motion keep their accuracy.
const FLOOR = 2, INFLATE = 2, SHRINK = 2, DEAD = 0.1, LOW_CONF = 1.5;
// The person got smaller (walked back from the phone, the video cut or zoomed out): the lengths start afresh from
// that moment, else every limb would look turned toward the camera for the length window's 10 s (scaleShrunk).
const SCALE_DROP = 0.75, SCALE_HOLD = 0.5;   // share of the full length, s it must last
// A cut in the video: the body's box changes size by CUT_SIZE (or its centre moves by CUT_MOVE of its size, or a mix of
// both) within two frames, and keeps that for CUT_FRAMES frames; not across a gap of CUT_GAP s without a body.
const CUT_SIZE = 1.3, CUT_MOVE = 0.3, CUT_FRAMES = 3, CUT_GAP = 0.25;
const STORAGE_KEY = 'poseTracker.calibration';

function byName(pose) {
  const m = {};
  (pose?.keypoints || []).forEach((k) => { m[k.name] = k; });
  return m;
}

const sorted = (a) => a.filter(Number.isFinite).sort((x, y) => x - y);
function quantile(a, q) {
  const s = sorted(a);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * q, lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
}
const mad = (a, m) => 1.4826 * quantile(a.map((v) => Math.abs(v - m)), 0.5);

// Shoulder width + hip width over the trunk length (midpoint to midpoint) in the image, and that trunk length.
// Facing the camera this is the person's own constant; turned by yaw it shrinks by cos(yaw) (widths only).
function widths(m, minScore) {
  const k = ['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip'].map((n) => m[n]);
  if (!k.every((p) => p && p.score >= minScore)) return null;
  const [ls, rs, lh, rh] = k;
  const trunk = Math.hypot((ls.x + rs.x - lh.x - rh.x) / 2, (ls.y + rs.y - lh.y - rh.y) / 2);
  if (!(trunk > 1)) return null;
  return { ratio: (Math.hypot(ls.x - rs.x, ls.y - rs.y) + Math.hypot(lh.x - rh.x, lh.y - rh.y)) / trunk, trunk };
}

/**
 * Calibration from a few seconds of standing still, facing the camera, limbs straight: the person's own width ratio
 * (so the view can be measured without average proportions) and segment lengths relative to the trunk.
 * @returns {{ wFront: number, spread: number, lengths: object, frames: number, ok: boolean }}
 */
export function calibrateStanding(poses, { minScore = 0.5 } = {}) {
  const ratios = [], len = {};
  for (const pose of poses) {
    const m = byName(pose), w = widths(m, minScore);
    if (!w) continue;
    ratios.push(w.ratio);
    SEGMENTS.forEach(([p, q]) => {
      const A = m[p], B = m[q];
      if (!A || !B || A.score < minScore || B.score < minScore) return;
      (len[`${p}-${q}`] ??= []).push(Math.hypot(B.x - A.x, B.y - A.y) / w.trunk);
    });
  }
  const wFront = quantile(ratios, 0.5);
  const lengths = Object.fromEntries(Object.entries(len).map(([k, v]) => [k, quantile(v, 0.5)]));
  const spread = mad(ratios, wFront) / wFront;
  return { wFront, spread, lengths, frames: ratios.length, ok: ratios.length >= 15 && spread < 0.1 };
}

// ---- the person's proportions: whose body is this ----
// A calibration holds the limb segments' lengths relative to the trunk and the width ratio: a few numbers that differ
// from person to person (by about 5% each) and stay the same for one person. They tell the people who use one device
// apart well enough to suggest who is training (never to decide it: bench/who-bench.js has the numbers).
const PARTS = {
  upperArm: ['left_shoulder-left_elbow', 'right_shoulder-right_elbow'], forearm: ['left_elbow-left_wrist', 'right_elbow-right_wrist'],
  thigh: ['left_hip-left_knee', 'right_hip-right_knee'], shank: ['left_knee-left_ankle', 'right_knee-right_ankle'],
};

/** A person's proportions from a calibration: { upperArm, forearm, thigh, shank } (left and right averaged, relative
 *  to the trunk length) and width (shoulders + hips over the trunk). Null without a calibration. */
export function proportions(cal) {
  if (!cal) return null;
  const out = {};
  for (const [name, keys] of Object.entries(PARTS)) {
    const v = keys.map((k) => cal.lengths?.[k]).filter((x) => x > 0);
    if (v.length) out[name] = v.reduce((a, b) => a + b, 0) / v.length;
  }
  if (cal.wFront > 0) out.width = cal.wFront;
  return out;
}

/** How different two sets of proportions are: the RMS relative difference over the parts both have (0.05 = 5%);
 *  NaN with fewer than four parts in common. */
export function proportionGap(a, b) {
  let sum = 0, n = 0;
  for (const k of Object.keys(a ?? {})) {
    if (!(a[k] > 0) || !(b?.[k] > 0)) continue;
    sum += ((a[k] - b[k]) / (0.5 * (a[k] + b[k]))) ** 2;
    n++;
  }
  return n >= 4 ? Math.sqrt(sum / n) : NaN;
}

/**
 * Who a calibration looks like among people ([{ id, name, calibration }], those without a calibration are left out):
 * { best, gap, next, sure }. sure: the best one is close (within maxGap) and clearly closer than the next one (by
 * margin), or is the only calibrated person and close.
 */
export function whoIs(cal, people, { maxGap = 0.045, margin = 0.03 } = {}) {
  const me = proportions(cal);
  const ranked = people.map((p) => ({ person: p, gap: proportionGap(me, proportions(p.calibration)) }))
    .filter((r) => Number.isFinite(r.gap)).sort((a, b) => a.gap - b.gap);
  const [first, second] = ranked;
  if (!first) return { best: null, gap: NaN, next: NaN, sure: false };
  return { best: first.person, gap: first.gap, next: second?.gap ?? NaN, sure: first.gap <= maxGap && (!second || second.gap - first.gap >= margin) };
}

/** The calibration remembered in this browser, or null. */
export function loadCalibration() {
  try {
    const cal = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return cal?.wFront > 0 ? cal : null;
  } catch {
    return null;
  }
}

export function saveCalibration(cal) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cal)); } catch { /* storage blocked: this session only */ }
}

/**
 * How far the body is turned from facing the camera (0°…90°), from its widths in the frames where the trunk looks
 * longest (upright: a forward lean toward the camera would shorten it and look like a frontal view).
 * Uses the calibration when there is one, else average proportions.
 * @returns {{ yaw: number, se: number, frames: number }}
 */
export function yawFromWidths(poses, cal = null, { minScore = 0.3 } = {}) {
  const ws = poses.map((p) => widths(byName(p), minScore)).filter(Boolean);
  if (ws.length < 5) return { yaw: NaN, se: NaN, frames: ws.length };
  const top = quantile(ws.map((w) => w.trunk), 0.95);
  const upright = ws.filter((w) => w.trunk >= 0.85 * top);
  const wFront = cal?.wFront ?? W_FRONT_DEFAULT;
  const yaws = upright.map((w) => Math.acos(Math.min(1, w.ratio / wFront)) * DEG);
  const yaw = quantile(yaws, 0.5);
  // neighbouring frames are correlated: count about one independent value per 5 frames
  return { yaw, se: mad(yaws, yaw) / Math.sqrt(Math.max(1, upright.length / 5)), frames: upright.length };
}

/** Shortening factor of the plane's horizontal axis in the image for a body turned by yaw (side, front or auto). */
export function planeFactor(yaw, plane) {
  return Math.cos(viewOffset(yaw, plane) / DEG);
}

/**
 * What to do with a view estimate (yawFromWidths, or a view tracker's, which also has the segment lengths) for the
 * selected plane. Two corrections (bench/angles-bench.js, mean range-of-motion error):
 *   - stretch: image x stretched by 1/cos(offset) (stretchPose); with the person's calibration, the best up to 70°
 *     off the plane (2.0°), without it 4.6° up to 60°, and nothing beyond;
 *   - depth: the limbs' foreshortening against their full length (planePose); 2.2° up to 60° without a calibration,
 *     9° beyond (47° uncorrected), even facing the camera for movements toward it.
 * The stretch is used with a calibration within its range, the depth correction otherwise once the lengths are known.
 * @param size - the body's share of the frame (quality.js), for the perspective part of the error left
 * @returns {{ plane, yaw, offset, c, corrected, method, lengths, residual, atEstimate, calibrated }}
 *   c: stretch factor for image x (1 = none, also with the depth correction); method: 'stretch', 'depth' or 'none';
 *   lengths: the segment lengths it uses; residual: largest joint-angle error left (°): for the stretch, the view over the plausible range of the turn (the width ratio's uncertainty
 *   and the estimate's noise) plus perspective; for the depth correction, what the bench leaves at that turn (limbs
 *   pointing almost straight at the camera barely shorten) plus perspective; atEstimate: the same if the estimate
 *   were exact (plus the projection error when the turn is too large to correct). Not included: the pose model's own
 *   keypoint error.
 */
export function viewCorrection(est, plane, cal = null, size = 0.6) {
  const calibrated = cal?.wFront > 0;
  const yaw = est?.yaw, offset = viewOffset(yaw, plane), lengths = est?.lengths ?? null;
  if (!Number.isFinite(offset)) {
    return { plane, yaw: NaN, offset: NaN, c: 1, corrected: false, method: 'none', lengths, residual: NaN, atEstimate: NaN, calibrated };
  }
  const kind = calibrated ? 'calibrated' : 'average';
  const corrected = offset >= MIN_CORRECT && offset <= MAX_CORRECT[kind];
  const c = corrected ? Math.cos(offset / DEG) : 1;
  const r = Math.cos(yaw / DEG), se = est.se || 0;
  const yawAt = (ratio) => Math.acos(Math.min(1, Math.max(0, ratio))) * DEG;
  const ends = [yawAt(r * (1 + RATIO_SD[kind])) - se, yawAt(r * (1 - RATIO_SD[kind])) + se]
    .map((y) => viewOffset(Math.min(90, Math.max(0, y)), plane));
  const left = (o) => scaleErrorBound(Math.cos(o / DEG) / c);
  const perspective = PERSPECTIVE_DEG * (size > 0 ? size : 0.6) * Math.sin(offset / DEG);
  if ((!calibrated || !corrected) && lengths?.trunk > 0 && offset >= MIN_CORRECT) {
    const left = DEPTH_DEG * Math.sin(offset / DEG) ** 6 + perspective;
    return { plane, yaw, offset, c: 1, corrected: true, method: 'depth', lengths, calibrated, residual: left, atEstimate: left };
  }
  return {
    plane, yaw, offset, c, corrected, method: corrected ? 'stretch' : 'none', lengths, calibrated,
    residual: Math.max(left(offset), ...ends.map(left)) + perspective, atEstimate: left(offset) + perspective,
  };
}

/** The pose as the view correction sees it, for bodyAngles2D. */
export function viewPose(pose, view) {
  if (!pose || !view) return pose;
  return view.method === 'depth' ? planePose(pose, view, view.lengths) : stretchPose(pose, view.c);
}

/**
 * Live view estimate from the frames of the last `windowS` seconds (in time order), re-estimated every `everyS`:
 * short enough to follow a turn within about 1.5 s; near side-on, frames leaning forward barely change it.
 * The time base is the caller's (camera clock or video time); a jump back (a looped video) starts over.
 */
export function createViewTracker({ windowS = 3, everyS = 0.25, lengthS = 10, lengthEveryS = 1 } = {}) {
  let buf = [], lastT = -Infinity, lastL = -Infinity, est = null, lengths = null, smaller = null, box = null, jump = null, boxT = -Infinity;
  const cuts = [];   // times from which everything started afresh (a cut in the video, the person got smaller)
  const reset = () => { buf = []; lastT = lastL = -Infinity; est = lengths = smaller = box = jump = null; boxT = -Infinity; cuts.length = 0; };
  const startAt = (t0) => {
    buf = buf.filter((e) => e.t >= t0);
    cuts.push(t0);
    lengths = smaller = null;
    lastT = -Infinity;
  };
  return {
    update(t, pose, cal) {
      if (buf.length && t < buf[buf.length - 1].t) reset();
      if (pose) buf.push({ t, pose });
      while (buf.length && buf[0].t < t - Math.max(windowS, lengthS)) buf.shift();
      // a cut in the video (another shot, nearer or further, or another person found): the body's box jumps between
      // two frames and stays there, where a movement changes it over many frames; a jump that goes back is a glitch
      const b = bodyBox(pose);
      // after a gap (nobody found for a moment) a movement may have changed the box as much: nothing to compare with
      if (b && boxT < t - CUT_GAP) { box = jump = null; }
      if (b) {
        boxT = t;
        // against the box two frames back: a cut the model takes two frames to follow (a fade, a person half found)
        if (jump && sameBox(b, jump.box) === true) {
          jump.box = b;
          if (++jump.n >= CUT_FRAMES) { startAt(jump.t); box = [b]; jump = null; }
        } else if (box && sameBox(b, box[0]) === false) jump = { t, box: b, n: 1 };
        else { jump = null; box = [...(box ?? []), b].slice(-2); }
      }
      // smaller for SCALE_HOLD (walked back from the phone, zoomed out): the lengths only from the frames since then
      const shrunk = scaleShrunk(pose, lengths);
      if (shrunk === false) smaller = null;
      else if (shrunk) {
        smaller ??= t;
        if (t - smaller >= SCALE_HOLD) startAt(smaller);
      }
      // until the lengths are known (about 10 frames), try every frame, so the correction starts within ~0.3 s
      if (t - lastL >= lengthEveryS || !lengths?.trunk) { lengths = segmentLengths(buf.map((e) => e.pose)); lastL = t; }
      if (t - lastT >= everyS) {
        let i = buf.length;
        while (i > 0 && buf[i - 1].t >= t - windowS) i--;
        est = { ...yawFromWidths(buf.slice(i).map((e) => e.pose), cal), lengths };
        lastT = t;
      }
      return est && { ...est, lengths };
    },
    reset,
    cuts,
  };
}

/** View estimate for every frame from the frames within ±halfS of it (re-estimated every stepS), for offline use. */
export function viewOverTime(times, poses, cal, { halfS = 2, stepS = 0.25, lengthHalfS = 5 } = {}) {
  const n = times.length, out = new Array(n).fill(null);
  // cuts and where the person got smaller, found as live: the windows do not reach across those times
  const tracker = createViewTracker();
  for (let j = 0; j < n; j++) tracker.update(times[j], poses[j], cal);
  const cuts = [-Infinity, ...tracker.cuts, Infinity];
  let lo = 0, hi = 0, i = 0, lo2 = 0, hi2 = 0, lengths = null, lastL = -Infinity, part = 0;
  for (let centre = times[0]; i < n; centre += stepS) {
    while (centre >= cuts[part + 1]) { part++; lastL = -Infinity; }
    while (lo < n && times[lo] < Math.max(centre - halfS, cuts[part])) lo++;
    if (hi < lo) hi = lo;
    while (hi < n && times[hi] <= centre + halfS && times[hi] < cuts[part + 1]) hi++;
    const from = Math.max(centre - lengthHalfS, cuts[part]), to = Math.min(centre + lengthHalfS, cuts[part + 1]);
    while (lo2 < n && times[lo2] < from) lo2++;
    if (hi2 < lo2) hi2 = lo2;
    while (hi2 < n && times[hi2] < to && times[hi2] <= centre + lengthHalfS) hi2++;
    if (centre - lastL >= 1) { lengths = segmentLengths(poses.slice(lo2, hi2).filter(Boolean)); lastL = centre; }
    const est = { ...yawFromWidths(poses.slice(lo, hi).filter(Boolean), cal), lengths };
    while (i < n && times[i] < centre + stepS / 2) out[i++] = est;
  }
  return out;
}

/**
 * View from segment-length changes during the movement (no calibration needed): each segment gives dy² = L² − k·dx²
 * with k = 1/c², so a regression of dy² on dx² with one slope shared by all segments (one intercept, L², per segment)
 * measures c. Biased low by perspective at normal distances (bench), so only the bench uses it.
 * @param {object[]} poses - frames of { keypoints: [{ name, x, y, score }] } in image pixels
 * @returns {{ c: number, offset: number, se: number, ok: boolean, segments: number, frames: number }}
 */
export function estimateView(poses, { minScore = 0.5, minFrames = 20 } = {}) {
  const segs = SEGMENTS.map(() => ({ a: [], b: [] }));
  for (const pose of poses) {
    const m = byName(pose);
    SEGMENTS.forEach(([p, q], i) => {
      const A = m[p], B = m[q];
      if (!A || !B || !(A.score >= minScore) || !(B.score >= minScore)) return;
      const dx = B.x - A.x, dy = B.y - A.y;
      segs[i].a.push(dx * dx);
      segs[i].b.push(dy * dy);
    });
  }
  // pooled within-segment regression: (b − mean b) = −k (a − mean a)
  let sab = 0, saa = 0, used = 0, n = 0;
  const centred = [];
  for (const s of segs) {
    if (s.a.length < minFrames) continue;
    const am = s.a.reduce((x, y) => x + y, 0) / s.a.length, bm = s.b.reduce((x, y) => x + y, 0) / s.b.length;
    const a = s.a.map((v) => v - am), b = s.b.map((v) => v - bm);
    for (let i = 0; i < a.length; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; }
    centred.push({ a, b });
    used++;
    n += a.length;
  }
  if (!used || !(saa > 0)) return { c: 1, offset: 0, se: NaN, ok: false, segments: used, frames: n };
  const k = -sab / saa;
  let rss = 0;
  for (const { a, b } of centred) for (let i = 0; i < a.length; i++) rss += (b[i] + k * a[i]) ** 2;
  const seK = Math.sqrt(rss / Math.max(1, n - used - 1) / saa);
  const c = k > 1 ? 1 / Math.sqrt(k) : 1;
  const offset = Math.acos(c) * DEG;
  // d(offset)/dk = 1 / (2k·sqrt(k − 1)), in degrees
  const se = k > 1 ? seK / (2 * k * Math.sqrt(k - 1)) * DEG : NaN;
  return { c, offset, se, ok: k > 1 && se < 5, segments: used, frames: n };
}

// ---- limbs turned toward the camera: depth from foreshortening ----
const SIDES = ['left', 'right'];
const segKey = (p, q) => `${p}-${q}`;
// shortest limb for a trunk length (segmentLengths): matched on the segment's key, the part where it ends
const MIN_SHARE = { 'hip-': 0.72, 'knee-': 0.72, 'shoulder-': 0.54, 'elbow-': 0.42 };

/**
 * Each segment's full length in pixels, as seen when it lies across the view (standing, limbs straight down): the
 * median of the frames where it looks longest (within 8% of its 95th percentile), so jitter does not inflate it.
 * Keys as in calibrateStanding's lengths, plus 'trunk' (hip midpoint to shoulder midpoint) and 'shoulders' (the
 * shoulder width, for scaleShrunk).
 */
export function segmentLengths(poses, { minScore = 0.3 } = {}) {
  const len = {};
  const add = (k, v) => { if (v > 1) (len[k] ??= []).push(v); };
  for (const pose of poses) {
    const m = byName(pose);
    SEGMENTS.forEach(([p, q]) => {
      const A = m[p], B = m[q];
      if (A && B && A.score >= minScore && B.score >= minScore) add(segKey(p, q), Math.hypot(B.x - A.x, B.y - A.y));
    });
    const t = trunkVector(m, minScore);
    if (t) add('trunk', Math.hypot(t.x, t.y));
    const ls = m.left_shoulder, rs = m.right_shoulder;
    if (ls && rs && ls.score >= minScore && rs.score >= minScore) add('shoulders', Math.hypot(ls.x - rs.x, ls.y - rs.y));
    for (const s of SIDES) {   // each side's own trunk line: how near that side is to the camera
      const A = m[`${s}_shoulder`], B = m[`${s}_hip`];
      if (A && B && A.score >= minScore && B.score >= minScore) add(s, Math.hypot(B.x - A.x, B.y - A.y));
    }
  }
  const near = len.left?.length >= 10 && len.right?.length >= 10 ? quantile(len.left, 0.5) / quantile(len.right, 0.5) : 1;
  delete len.left; delete len.right;
  const out = {};
  for (const [k, v] of Object.entries(len)) {
    if (v.length < 10) continue;
    const top = quantile(v, 0.95);
    out[k] = quantile(v.filter((x) => x >= 0.92 * top), 0.5);
  }
  // a limb never seen at full length (seated facing the camera, the thighs point at it the whole time) would be taken
  // as shorter than it is, and read as nearly straight: no limb is shorter than this share of the trunk (adult
  // proportions about 15% under typical: thigh and shank 0.85, upper arm 0.64, forearm 0.5 of shoulder–hip)
  if (out.trunk > 0) {
    for (const k of Object.keys(out)) {
      const part = Object.keys(MIN_SHARE).find((p) => k.includes(p));
      if (part) out[k] = Math.max(out[k], MIN_SHARE[part] * out.trunk);
    }
  }
  // a limb brought toward the camera looks longer (perspective), which would read as a bend when it is straight:
  // left and right are about equally long once scaled for the side nearer the camera, and a length too short errs
  // the harmless way (straight reads straight)
  for (const k of Object.keys(out)) {
    const other = k.replaceAll('left_', 'RIGHT_').replaceAll('right_', 'left_').replaceAll('RIGHT_', 'right_');
    const o = out[other] * (k.startsWith('left_') ? near : 1 / near);
    if (k !== other && o > 0.85 * out[k] && o < out[k]) out[k] = o;
  }
  return out;
}

/**
 * Whether the person in this pose looks smaller than the lengths say: they walked away from the camera, or the video
 * cut or zoomed out. Most segments shorter than their full length at once (the third longest under SCALE_DROP of
 * its own), and the shoulder width too: a pose alone shortens some limbs (turned toward the camera), and lying down
 * toward the camera shortens them all but not the shoulders, while turning side-on narrows the shoulders but not
 * the limbs. Null when too little is seen to tell.
 */
export function scaleShrunk(pose, lengths, { minScore = 0.3 } = {}) {
  if (!pose || !(lengths?.shoulders > 0)) return null;
  const m = byName(pose), ratios = [];
  const ok = (A, B) => A && B && A.score >= minScore && B.score >= minScore;
  for (const [p, q] of SEGMENTS) {
    const A = m[p], B = m[q], L = lengths[segKey(p, q)];
    if (ok(A, B) && L > 0) ratios.push(Math.hypot(B.x - A.x, B.y - A.y) / L);
  }
  const t = trunkVector(m, minScore);
  if (t && lengths.trunk > 0) ratios.push(Math.hypot(t.x, t.y) / lengths.trunk);
  const ls = m.left_shoulder, rs = m.right_shoulder;
  if (ratios.length < 4 || !ok(ls, rs)) return null;
  ratios.sort((a, b) => b - a);
  return ratios[2] < SCALE_DROP && Math.hypot(ls.x - rs.x, ls.y - rs.y) / lengths.shoulders < SCALE_DROP;
}

// the keypoints seen, when enough of them are
function bodyBox(pose, minScore = 0.3) {
  const ks = (pose?.keypoints ?? []).filter((k) => k.score >= minScore && Number.isFinite(k.x) && Number.isFinite(k.y));
  if (ks.length < 6) return null;
  return Object.fromEntries(ks.map((k) => [k.name, k]));
}
// centre and size (3× the RMS distance from the centre, about the box diagonal) of the named keypoints
function spread(pts, names) {
  const x = names.reduce((s, n) => s + pts[n].x, 0) / names.length, y = names.reduce((s, n) => s + pts[n].y, 0) / names.length;
  return { x, y, size: 3 * Math.sqrt(names.reduce((s, n) => s + (pts[n].x - x) ** 2 + (pts[n].y - y) ** 2, 0) / names.length) };
}
// Size change and move weighed together (a smaller jump in both is a cut too), on the keypoints both frames saw, so a
// keypoint found in one frame and lost in the next (close-ups, legs at the frame's edge) changes nothing; null when
// too few are common to tell.
function sameBox(pa, pb) {
  const names = Object.keys(pa).filter((n) => pb[n]);
  if (names.length < 5) return null;
  const a = spread(pa, names), b = spread(pb, names);
  if (!(a.size > 0 && b.size > 0)) return null;
  return (Math.log(a.size / b.size) / Math.log(CUT_SIZE)) ** 2
    + (Math.hypot(a.x - b.x, a.y - b.y) / (CUT_MOVE * Math.max(a.size, b.size))) ** 2 < 1;
}

function trunkVector(m, minScore) {
  const k = ['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip'].map((n) => m[n]);
  if (!k.every((p) => p && p.score >= minScore)) return null;
  const [ls, rs, lh, rh] = k;
  return { x: (ls.x + rs.x - lh.x - rh.x) / 2, y: (ls.y + rs.y - lh.y - rh.y) / 2 };
}

/**
 * The pose redrawn in the movement plane, for bodyAngles2D, from two estimates of each segment's in-plane horizontal
 * part h (its vertical part is the image's, with a level camera):
 *   - stretch: image x / c, as stretchPose; noise grows as 1/c, useless when the plane faces the camera edge-on;
 *   - length:  |h| = √(L² − dy²) with L the segment's full length; exact for any turn of a vertical plane, but noisy
 *     when the segment is nearly vertical (its length then barely changes) and blind to the sign.
 * They are weighted by their expected noise; the length one has the jitter's share taken off (FLOOR, INFLATE), and the
 * result fades toward straight across the view unless it stands out from its uncertainty (SHRINK, DEAD), so a still
 * limb seen edge-on stays still instead of jumping with the jitter.
 * The sign comes from the image when it shows it, else from the body: the trunk, thigh and upper arm swing forward
 * (or outward, for the front plane), the elbow bends forward, the knee bends back (a foot on the ground puts the
 * ankle behind the knee).
 * Not modelled: perspective (a limb brought toward the camera looks longer) and a camera that looks up or down.
 * @param view - viewCorrection result (plane, offset)
 * @param lengths - segmentLengths
 * @param noise - a segment's noise along each image axis relative to the trunk length (1 SD), for confident keypoints;
 *   it grows as their scores drop (hidden ones jitter more)
 */
export function planePose(pose, view, lengths, { noise = 0.03, minScore = 0.3 } = {}) {
  const m = byName(pose);
  const offset = view?.offset;
  if (!pose || !Number.isFinite(offset) || !(lengths?.trunk > 0)) return pose;
  const plane = view.plane === 'front' || (view.plane === 'auto' && view.yaw < 45) ? 'front' : 'side';
  const c = Math.cos(Math.min(90, Math.max(0, offset)) / DEG);
  const ok = (k) => k && k.score >= minScore;
  // image direction of the plane's positive horizontal axis: forward (side plane) or the body's left (front plane)
  let dir = 1;
  if (plane === 'side') {
    const ls = m.left_shoulder, rs = m.right_shoulder;
    if (ok(m.nose) && ok(ls) && ok(rs)) dir = Math.sign(m.nose.x - (ls.x + rs.x) / 2) || 1;
  } else if (ok(m.left_shoulder) && ok(m.right_shoulder)) {
    dir = Math.sign(m.left_shoulder.x - m.right_shoulder.x) || 1;
  }
  // signed angle from straight down (degrees) of a horizontal part h and an image vertical part dy (down +)
  const down = (h, dy) => Math.atan2(h, dy) * DEG;
  // h for one segment; prior(hMag, dy) → sign when the image does not show it (0: no preference)
  const unit = noise * lengths.trunk;
  const horiz = (vx, vy, L, sigma, prior) => {
    const hs = c > 0.02 ? dir * vx / c : NaN, varS = (sigma / Math.max(c, 0.02)) ** 2;
    if (sigma > LOW_CONF * unit) return c >= 0.5 ? hs : dir * vx;
    // jitter alone makes a limb hanging straight down look turned by 15–20°: a soft threshold removes that and fades
    // out for clear turns (x³ / (x² + τ²) ≈ x once x ≫ τ); one pointing up is mid-movement and keeps its value
    const x = Math.max(0, L * L - vy * vy), tau = FLOOR * L * sigma;
    const hl = x > 0 ? Math.sqrt(x * x * x / (x * x + tau * tau)) : 0;
    const varL = (vy * vy + L * L) * sigma * sigma / Math.max(hl * hl - INFLATE * 2 * L * sigma, (0.15 * L) ** 2);
    const sign = Number.isFinite(hs) && Math.abs(hs) > 3 * Math.sqrt(varS) ? Math.sign(hs) : prior(hl, vy);
    const l = sign * hl;
    const h = Number.isFinite(hs) ? (hs / varS + l / varL) / (1 / varS + 1 / varL) : l;
    // a limb hanging down: what does not stand out from its own uncertainty fades toward straight down, its rest
    // (one pointing up is mid-movement, where no such rest is likely)
    const v = (Number.isFinite(hs) ? 1 / (1 / varS + 1 / varL) : varL) - (DEAD * L) ** 2;
    if (!(v > 0) || vy <= 0) return h;
    const r2 = h * h / (SHRINK * SHRINK * v), q = r2 * r2;
    return h * q / (1 + q);
  };
  const vec = (A, B) => (ok(A) && ok(B) ? { x: B.x - A.x, y: B.y - A.y, sigma: unit * Math.min(3, 0.9 / Math.min(A.score, B.score)) } : null);
  const out = [];
  const put = (name, x, y, score) => out.push({ name, x, y, score });
  // the trunk, shared by both sides
  const tv = trunkVector(m, minScore), Lt = lengths.trunk;
  const tSigma = unit * Math.min(3, 0.9 / Math.min(...['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip'].map((n) => m[n]?.score ?? 1)));
  // the trunk leans forward (side plane); sideways (front plane) it rarely leans, and noise must not make it
  const trunk = tv && Lt ? { h: horiz(tv.x, tv.y, Lt, tSigma, () => (plane === 'side' ? 1 : 0)), y: tv.y } : null;
  const ankles = SIDES.map((s) => m[`${s}_ankle`]).filter(ok);
  const lowest = ankles.length ? Math.max(...ankles.map((a) => a.y)) : NaN;
  for (const s of SIDES) {
    const k = (n) => m[`${s}_${n}`];
    const out1 = plane === 'front' ? (s === 'left' ? 1 : -1) : 1;   // swing direction of the first segment
    const hip = k('hip'), sh = k('shoulder');
    const base = ok(hip) ? { x: 0, y: hip.y } : null;
    if (base) put(`${s}_hip`, base.x, base.y, hip.score);
    // without both hips this side's own trunk line; without this side's hip (cropped by a close framing) the arm is
    // still redrawn, from the shoulder where it is seen: the elbow needs no hip
    const v0 = !trunk && base ? vec(hip, sh) : null;
    const own = trunk ?? (v0 ? { h: horiz(v0.x, v0.y, Lt, v0.sigma, () => (plane === 'side' ? 1 : 0)), y: v0.y } : null);
    const shoulder = !ok(sh) ? null : base ? (own ? { x: base.x + own.h, y: base.y + own.y } : null) : { x: 0, y: sh.y };
    if (shoulder) put(`${s}_shoulder`, shoulder.x, shoulder.y, sh.score);
    // a two-segment chain from a placed joint: first segment by its prior, second by the hinge rule
    const chain = (from, p, q, r, bendBack) => {
      if (!from) return;
      const v1 = vec(k(p), k(q)), L1 = lengths[segKey(`${s}_${p}`, `${s}_${q}`)];
      if (!v1 || !L1) return;
      const h1 = horiz(v1.x, v1.y, L1, v1.sigma, () => out1);
      const P = { x: from.x + h1, y: from.y + v1.y };
      put(`${s}_${q}`, P.x, P.y, k(q).score);
      const v2 = vec(k(q), k(r)), L2 = lengths[segKey(`${s}_${q}`, `${s}_${r}`)];
      if (!v2 || !L2) return;
      const a1 = down(h1, v1.y);
      const h2 = horiz(v2.x, v2.y, L2, v2.sigma, (hl, vy) => {
        if (plane === 'front') return out1;
        const a2 = Math.abs(down(hl, vy));
        if (bendBack) {   // knee: the shank swings back from the thigh; a foot on the ground means it surely does
          const planted = Number.isFinite(lowest) && lowest - k(r).y < 0.15 * L2;
          return planted || a2 > a1 ? -1 : 1;
        }
        return 1;   // elbow: the forearm swings forward from the upper arm, whichever way that points
      });
      put(`${s}_${r}`, P.x + h2, P.y + v2.y, k(r).score);
    };
    chain(base, 'hip', 'knee', 'ankle', true);
    chain(shoulder, 'shoulder', 'elbow', 'wrist', false);
  }
  return { ...pose, keypoints: out };
}

/** The pose with image x stretched by 1/c, so angles in the measured plane are seen as if straight on. */
export function stretchPose(pose, c) {
  if (!pose || !(c > 0) || c >= 1) return pose;
  return { ...pose, keypoints: pose.keypoints.map((k) => ({ ...k, x: k.x / c })) };
}
