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
 * What to do with a view estimate (yawFromWidths) for the selected plane.
 * @param size - the body's share of the frame (quality.js), for the perspective part of the error left
 * @returns {{ plane, yaw, offset, c, corrected, residual, atEstimate, calibrated }}
 *   c: stretch factor for image x (1 = none); residual: largest joint-angle error left (°): the view over the
 *   plausible range of the turn (the width ratio's uncertainty and the estimate's noise) plus perspective;
 *   atEstimate: the same if the estimate were exact (perspective only when corrected, plus the projection error
 *   when the turn is too large to correct). Not included: the pose model's own keypoint error.
 */
export function viewCorrection(est, plane, cal = null, size = 0.6) {
  const calibrated = cal?.wFront > 0;
  const yaw = est?.yaw, offset = viewOffset(yaw, plane);
  if (!Number.isFinite(offset)) {
    return { plane, yaw: NaN, offset: NaN, c: 1, corrected: false, residual: NaN, atEstimate: NaN, calibrated };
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
  return {
    plane, yaw, offset, c, corrected, calibrated,
    residual: Math.max(left(offset), ...ends.map(left)) + perspective, atEstimate: left(offset) + perspective,
  };
}

/**
 * Live view estimate from the frames of the last `windowS` seconds (in time order), re-estimated every `everyS`:
 * short enough to follow a turn within about 1.5 s; near side-on, frames leaning forward barely change it.
 * The time base is the caller's (camera clock or video time); a jump back (a looped video) starts over.
 */
export function createViewTracker({ windowS = 3, everyS = 0.25 } = {}) {
  let buf = [], lastT = -Infinity, est = null;
  const reset = () => { buf = []; lastT = -Infinity; est = null; };
  return {
    update(t, pose, cal) {
      if (buf.length && t < buf[buf.length - 1].t) reset();
      if (pose) buf.push({ t, pose });
      while (buf.length && buf[0].t < t - windowS) buf.shift();
      if (t - lastT >= everyS) { est = yawFromWidths(buf.map((e) => e.pose), cal); lastT = t; }
      return est;
    },
    reset,
  };
}

/** View estimate for every frame from the frames within ±halfS of it (re-estimated every stepS), for offline use. */
export function viewOverTime(times, poses, cal, { halfS = 2, stepS = 0.25 } = {}) {
  const n = times.length, out = new Array(n).fill(null);
  let lo = 0, hi = 0, i = 0;
  for (let centre = times[0]; i < n; centre += stepS) {
    while (lo < n && times[lo] < centre - halfS) lo++;
    while (hi < n && times[hi] <= centre + halfS) hi++;
    const est = yawFromWidths(poses.slice(lo, hi).filter(Boolean), cal);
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

/** The pose with image x stretched by 1/c, so angles in the measured plane are seen as if straight on. */
export function stretchPose(pose, c) {
  if (!pose || !(c > 0) || c >= 1) return pose;
  return { ...pose, keypoints: pose.keypoints.map((k) => ({ ...k, x: k.x / c })) };
}
