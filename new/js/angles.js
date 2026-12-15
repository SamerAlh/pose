// js/angles.js
import { store } from './store.js';
import { bodyYaw, viewOffset, projectionErrorBound } from './quality.js';
import { viewPose } from './calibration.js';

/**
 * Angles: 2D from pose.keypoints (x,y), in clinical conventions:
 *   EL/ER, KL/KR, HL/HR – elbow, knee, hip flexion: 0° = straight, increases with bending
 *   AL/AR               – shoulder elevation (arm vs trunk): 0° = arm along the trunk
 *   TL/TR               – trunk inclination from vertical: 0° = upright (both use the trunk midline, so they agree)
 * The trunk axis runs from the hip midpoint to the shoulder midpoint. 2D angles are unsigned (hyperextension reads as
 * a small positive flexion); when the movement plane is turned away from the camera, the view correction
 * (calibration.js) stretches the image back before measuring.
 * Distances: compute per-side joint-to-joint pixel lengths.
 * Segment scores (bar fading): normalized ratios to a reference width (shoulders/hips), and the max observed ratios.
 */

function clamp(x, a, b){ return Math.max(a, Math.min(b, x)); }

function kpMap2D(pose){
  const m = {};
  (pose?.keypoints || []).forEach(k => { m[k.name] = k; });
  return m;
}

function thr(){ return store.SCORE_THR ?? 0.3; }

function ok2(m, a, b){
  const t = thr();
  return (m[a]?.score ?? 0) > t && (m[b]?.score ?? 0) > t;
}
function ok3(m, a, b, c){
  const t = thr();
  return (m[a]?.score ?? 0) > t && (m[b]?.score ?? 0) > t && (m[c]?.score ?? 0) > t;
}

// -------------------- Angles (2D) --------------------

/** Internal angle at B between BA and BC in 2D. Returns [0..180]. */
function internalAngle2D(A, B, C){
  if(!A || !B || !C) return NaN;

  const bax = A.x - B.x;
  const bay = A.y - B.y;
  const bcx = C.x - B.x;
  const bcy = C.y - B.y;

  const n1 = Math.hypot(bax, bay);
  const n2 = Math.hypot(bcx, bcy);
  if(n1 < 1e-6 || n2 < 1e-6) return NaN;

  const dot = bax*bcx + bay*bcy;
  const c = clamp(dot / (n1*n2), -1, 1);
  return Math.acos(c) * 180 / Math.PI;
}

/** Flexion angle: straight (~180 internal) -> ~0°, bending -> increases. */
function flexFromInternal(internalDeg){
  if(!Number.isFinite(internalDeg)) return NaN;
  return clamp(180 - internalDeg, 0, 180);
}

// -------------------- Distances (2D) --------------------

function dist2D(A, B){
  if(!A || !B) return NaN;
  return Math.hypot(B.x - A.x, B.y - A.y);
}

function emaUpdate(obj, key, val, alpha){
  if(!Number.isFinite(val)) return;
  if(!Number.isFinite(obj[key])) obj[key] = val;
  else obj[key] = obj[key]*(1-alpha) + alpha*val;
}

function symScore(l, r){
  if(!Number.isFinite(l) || !Number.isFinite(r)) return 1;
  const s = 1 - (Math.abs(l - r) / Math.max(1e-6, l + r));
  return clamp(s, 0, 1);
}

/**
 * Update store.distRaw / store.distEma with pixel distances.
 * Also update store.calib with:
 * - shoulderW_px (EMA)
 * - hipW_px (EMA)
 * - normalized ratios (EMA) and ratiosMax (max observed)
 *
 * “Lateral use”: left/right distances are measured independently (UA_L vs UA_R etc.)
 */
function updateDistancesAndCalibration(m){
  const alpha = store.DIST_ALPHA ?? 0.25;

  // Raw distances (pixels)
  const SW  = ok2(m,'left_shoulder','right_shoulder') ? dist2D(m.left_shoulder, m.right_shoulder) : NaN;
  const HW  = ok2(m,'left_hip','right_hip')           ? dist2D(m.left_hip, m.right_hip)           : NaN;

  const UA_L = ok2(m,'left_shoulder','left_elbow') ? dist2D(m.left_shoulder, m.left_elbow) : NaN;
  const UA_R = ok2(m,'right_shoulder','right_elbow') ? dist2D(m.right_shoulder, m.right_elbow) : NaN;

  const LA_L = ok2(m,'left_elbow','left_wrist') ? dist2D(m.left_elbow, m.left_wrist) : NaN;
  const LA_R = ok2(m,'right_elbow','right_wrist') ? dist2D(m.right_elbow, m.right_wrist) : NaN;

  const TH_L = ok2(m,'left_hip','left_knee') ? dist2D(m.left_hip, m.left_knee) : NaN;
  const TH_R = ok2(m,'right_hip','right_knee') ? dist2D(m.right_hip, m.right_knee) : NaN;

  const SH_L = ok2(m,'left_knee','left_ankle') ? dist2D(m.left_knee, m.left_ankle) : NaN;
  const SH_R = ok2(m,'right_knee','right_ankle') ? dist2D(m.right_knee, m.right_ankle) : NaN;

  const TS_L = ok2(m,'left_shoulder','left_hip') ? dist2D(m.left_shoulder, m.left_hip) : NaN;
  const TS_R = ok2(m,'right_shoulder','right_hip') ? dist2D(m.right_shoulder, m.right_hip) : NaN;

  // Save raw
  store.distRaw = store.distRaw || {};
  Object.assign(store.distRaw, { SW, HW, UA_L, UA_R, LA_L, LA_R, TH_L, TH_R, SH_L, SH_R, TS_L, TS_R });

  // EMA
  store.distEma = store.distEma || {};
  for (const [k,v] of Object.entries(store.distRaw)){
    emaUpdate(store.distEma, k, v, alpha);
  }

  // Calibration: reference widths
  store.calib = store.calib || {
    shoulderW_px: NaN,
    hipW_px: NaN,
    ratiosEma: {},
    ratiosMax: {},
    lastUpdateMs: 0
  };
  emaUpdate(store.calib, 'shoulderW_px', store.distRaw.SW, alpha);
  emaUpdate(store.calib, 'hipW_px', store.distRaw.HW, alpha);

  const SWref = store.calib.shoulderW_px;
  const HWref = store.calib.hipW_px;

  // Choose reference per segment:
  // - arms normalize by shoulder width
  // - legs normalize by hip width (fallback to shoulder if hip missing)
  const refArm = Number.isFinite(SWref) && SWref > 5 ? SWref : NaN;
  const refLeg = (Number.isFinite(HWref) && HWref > 5) ? HWref : refArm;

  // helper: update ratio EMA + max
  const rE = store.calib.ratiosEma;
  const rM = store.calib.ratiosMax;

  function updRatio(name, lenPx, refPx){
    if(!Number.isFinite(lenPx) || !Number.isFinite(refPx) || refPx <= 1e-6) return;
    const r = lenPx / refPx;
    emaUpdate(rE, name, r, alpha);
    if(!Number.isFinite(rM[name])) rM[name] = r;
    else if(r > rM[name]) rM[name] = r; // max observed (less foreshortened)
  }

  // Arms (lateral L/R)
  updRatio('UA_L', UA_L, refArm);
  updRatio('UA_R', UA_R, refArm);
  updRatio('LA_L', LA_L, refArm);
  updRatio('LA_R', LA_R, refArm);
  updRatio('TS_L', TS_L, refArm);
  updRatio('TS_R', TS_R, refArm);

  // Legs (lateral L/R)
  updRatio('TH_L', TH_L, refLeg);
  updRatio('TH_R', TH_R, refLeg);
  updRatio('SH_L', SH_L, refLeg);
  updRatio('SH_R', SH_R, refLeg);

  store.calib.lastUpdateMs = performance.now?.() ?? Date.now();
}

function segScore(name){
  const rE = store.calib?.ratiosEma?.[name];
  const rM = store.calib?.ratiosMax?.[name];
  if(!Number.isFinite(rE) || !Number.isFinite(rM) || rM <= 1e-6) return NaN;
  return clamp(rE / rM, 0, 1);
}

// How well the angles show the selected plane: 1 when the view leaves no error, 0 when they may be off by 10° or
// more. `residual` is the error left after the view correction; without it, that of the uncorrected view.
// Also records which plane the body faces, for the "auto" mode of the 3D angles.
function orientationScore(mode, yaw, residual){
  const r = Number.isFinite(yaw) ? yaw * Math.PI / 180 : NaN;
  store.planeOrientation = { frontness: Math.cos(r), sideness: Math.sin(r), yaw };
  const err = Number.isFinite(residual) ? residual : projectionErrorBound(viewOffset(yaw, mode));
  return Number.isFinite(err) ? clamp(1 - err / 10, 0, 1) : 1;
}

export function updatePlaneScores(yaw, residual){
  const mode = store.planeMode || 'side';
  const orient = orientationScore(mode, yaw, residual);

  const sUA_L = segScore('UA_L'), sUA_R = segScore('UA_R');
  const sLA_L = segScore('LA_L'), sLA_R = segScore('LA_R');
  const sTH_L = segScore('TH_L'), sTH_R = segScore('TH_R');
  const sSH_L = segScore('SH_L'), sSH_R = segScore('SH_R');
  const sTS_L = segScore('TS_L'), sTS_R = segScore('TS_R');

  const symUA = symScore(sUA_L, sUA_R);
  const symLA = symScore(sLA_L, sLA_R);
  const symTH = symScore(sTH_L, sTH_R);
  const symSH = symScore(sSH_L, sSH_R);
  const symTS = symScore(sTS_L, sTS_R);

  const score = (base, sym) => {
    if (!Number.isFinite(base)) return NaN;
    const s = Number.isFinite(sym) ? (0.6 + 0.4 * sym) : 1;
    return clamp(base * s * orient, 0, 1);
  };

  const scores = {
    EL: score(Math.min(sUA_L, sLA_L), Math.min(symUA, symLA)),
    ER: score(Math.min(sUA_R, sLA_R), Math.min(symUA, symLA)),
    KL: score(Math.min(sTH_L, sSH_L), Math.min(symTH, symSH)),
    KR: score(Math.min(sTH_R, sSH_R), Math.min(symTH, symSH)),
    HL: score(Math.min(sTS_L, sTH_L), Math.min(symTS, symTH)),
    HR: score(Math.min(sTS_R, sTH_R), Math.min(symTS, symTH)),
    AL: score(Math.min(sUA_L, sTS_L), Math.min(symUA, symTS)),
    AR: score(Math.min(sUA_R, sTS_R), Math.min(symUA, symTS)),
    TL: score(sTS_L, symTS),
    TR: score(sTS_R, symTS),
  };

  store.planeScores = scores;
}

export function resetPlaneCalibration(){
  if (!store.calib) return;
  store.calib.ratiosMax = {};
  store.calib.lastUpdateMs = 0;
}

// -------------------- Public API --------------------

// Keypoints behind each angle (same as in computeAngles).
const ANGLE_POINTS = {
  EL: ['left_shoulder','left_elbow','left_wrist'],
  ER: ['right_shoulder','right_elbow','right_wrist'],
  KL: ['left_hip','left_knee','left_ankle'],
  KR: ['right_hip','right_knee','right_ankle'],
  HL: ['left_shoulder','left_hip','left_knee'],
  HR: ['right_shoulder','right_hip','right_knee'],
  AL: ['left_elbow','left_shoulder','left_hip'],
  AR: ['right_elbow','right_shoulder','right_hip'],
  TL: ['left_shoulder','left_hip'],
  TR: ['right_shoulder','right_hip'],
};

/** Confidence of each angle: the lowest score among its keypoints (0 when a keypoint is missing). */
export function angleConfidence(pose){
  const m = kpMap2D(pose);
  const out = {};
  for (const [key, pts] of Object.entries(ANGLE_POINTS)){
    out[key] = Math.min(...pts.map(p => m[p]?.score ?? 0));
  }
  return out;
}

/**
 * The angles, with the trunk axis from the hip midpoint to the shoulder midpoint (the anatomical definition).
 * The same-side shoulder–hip line also carries half the shoulder-to-hip width difference, which tilts it by up to
 * ~9° whenever the camera sees the body's width (front or turned views). Each side counts by its keypoint scores,
 * so a hidden far side counts little; side-on the width is not seen, so that side is not needed. Pure (no state).
 * `sameSide` measures against each side's own shoulder–hip line instead (the earlier definition, for comparison).
 */
export function bodyAngles2D(pose, { sameSide = false } = {}){
  const m = kpMap2D(pose);
  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const between = (u, v) => {
    const n1 = Math.hypot(u.x, u.y), n2 = Math.hypot(v.x, v.y);
    if (n1 < 1e-6 || n2 < 1e-6) return NaN;
    return Math.acos(clamp((u.x * v.x + u.y * v.y) / (n1 * n2), -1, 1)) * 180 / Math.PI;
  };
  let wSum = 0;
  const trunk = { x: 0, y: 0 };   // hip → shoulder (up)
  for (const s of ['left', 'right']) {
    if (!ok2(m, `${s}_shoulder`, `${s}_hip`)) continue;
    const w = Math.min(m[`${s}_shoulder`].score, m[`${s}_hip`].score), v = sub(m[`${s}_shoulder`], m[`${s}_hip`]);
    trunk.x += w * v.x; trunk.y += w * v.y; wSum += w;
  }
  const midline = wSum > 0 ? { x: trunk.x / wSum, y: trunk.y / wSum } : null;
  const out = {};
  for (const [S, s] of [['L', 'left'], ['R', 'right']]) {
    const k = (name) => m[`${s}_${name}`];
    const axis = !sameSide ? midline : ok2(m, `${s}_shoulder`, `${s}_hip`) ? sub(k('shoulder'), k('hip')) : null;
    out[`E${S}`] = ok3(m, `${s}_shoulder`, `${s}_elbow`, `${s}_wrist`) ? flexFromInternal(internalAngle2D(k('shoulder'), k('elbow'), k('wrist'))) : NaN;
    out[`K${S}`] = ok3(m, `${s}_hip`, `${s}_knee`, `${s}_ankle`) ? flexFromInternal(internalAngle2D(k('hip'), k('knee'), k('ankle'))) : NaN;
    // hip flexion: thigh against the trunk axis; shoulder elevation: upper arm against the trunk axis pointing down
    out[`H${S}`] = axis && ok2(m, `${s}_hip`, `${s}_knee`) ? flexFromInternal(between(axis, sub(k('knee'), k('hip')))) : NaN;
    // with no hip in view (a close framing for an arm exercise) the arm is measured against straight down, as if the
    // trunk were upright; the trunk itself stays unknown
    const armRef = axis ? { x: -axis.x, y: -axis.y } : { x: 0, y: 1 };
    out[`A${S}`] = ok2(m, `${s}_shoulder`, `${s}_elbow`) ? between(sub(k('elbow'), k('shoulder')), armRef) : NaN;
    // trunk inclination from vertical (image y points down)
    out[`T${S}`] = axis ? between(axis, { x: 0, y: -1 }) : NaN;
  }
  return out;
}

/**
 * Angles of one frame for live use and recording; also updates the distances and segment scores (bar fading).
 * @param view - calibration.js viewCorrection for this moment (null: no correction)
 */
export function computeAngles(pose, view = null){
  updateDistancesAndCalibration(kpMap2D(pose));
  updatePlaneScores(view ? view.yaw : bodyYaw(pose), view?.residual);
  return bodyAngles2D(viewPose(pose, view));
}
