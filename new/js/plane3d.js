// js/plane3d.js
import { store } from './store.js';

function clamp(x, a, b){ return Math.max(a, Math.min(b, x)); }

function vsub(a, b){ return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function vadd(a, b){ return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
function vscale(a, s){ return { x: a.x * s, y: a.y * s, z: a.z * s }; }
function vdot(a, b){ return a.x * b.x + a.y * b.y + a.z * b.z; }
function vcross(a, b){
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}
function vnorm(a){
  const n = Math.hypot(a.x, a.y, a.z);
  if (n < 1e-6) return null;
  return { x: a.x / n, y: a.y / n, z: a.z / n };
}

function kpMap3D(pose){
  const m = {};
  const arr = pose?.keypoints3D || [];
  arr.forEach(k => { m[k.name] = k; });
  return m;
}

function ok3D(m, a, b, c){
  const t = store.SCORE_THR ?? 0.3;
  const ka = m[a], kb = m[b], kc = m[c];
  const sa = ka?.score ?? 1;
  const sb = kb?.score ?? 1;
  const sc = kc?.score ?? 1;
  return ka && kb && kc && sa > t && sb > t && sc > t;
}

function buildBodyFrame(m){
  const ls = m.left_shoulder, rs = m.right_shoulder;
  const lh = m.left_hip, rh = m.right_hip;
  if (!ls || !rs || !lh || !rh) return null;

  const shoulderMid = vscale(vadd(ls, rs), 0.5);
  const hipMid = vscale(vadd(lh, rh), 0.5);

  const up = vnorm(vsub(shoulderMid, hipMid));
  const lr = vnorm(vsub(rs, ls));
  if (!up || !lr) return null;

  let fwd = vnorm(vcross(lr, up));
  if (!fwd) return null;

  return { up, lr, fwd, origin: hipMid };
}

function planeAxes(frame, mode){
  if (mode === 'front') return { u: frame.lr, v: frame.up };
  if (mode === 'side') return { u: frame.fwd, v: frame.up };
  // fallback
  return { u: frame.fwd, v: frame.up };
}

function angleOnPlane(A, B, C, u, v){
  const BA = vsub(A, B);
  const BC = vsub(C, B);
  const a = { x: vdot(BA, u), y: vdot(BA, v) };
  const c = { x: vdot(BC, u), y: vdot(BC, v) };

  const n1 = Math.hypot(a.x, a.y);
  const n2 = Math.hypot(c.x, c.y);
  if (n1 < 1e-6 || n2 < 1e-6) return NaN;

  const cos = clamp((a.x * c.x + a.y * c.y) / (n1 * n2), -1, 1);
  const internal = Math.acos(cos) * 180 / Math.PI;
  return clamp(180 - internal, 0, 180);
}

// World landmarks follow the image axes (y points down), so "up" is -y; this assumes a level camera.
const UP = { x: 0, y: -1, z: 0 };

// The body axis u with its vertical component removed, so trunk lean is measured against gravity, not the trunk.
function horizontalOf(u){
  return vnorm(vsub(u, vscale(UP, vdot(u, UP))));
}

/** Trunk inclination (hip → shoulder) from vertical within the plane of uh and UP: 0° = upright. */
function inclinationOnPlane(hip, shoulder, uh){
  if (!uh) return NaN;
  const d = vsub(shoulder, hip);
  const p = { x: vdot(d, uh), y: vdot(d, UP) };
  const n = Math.hypot(p.x, p.y);
  if (n < 1e-6) return NaN;
  return Math.acos(clamp(p.y / n, -1, 1)) * 180 / Math.PI;
}

export function computePlaneAngles3D(pose, mode = 'side'){
  if (!pose?.keypoints3D || pose.keypoints3D.length === 0) return null;
  const m = kpMap3D(pose);
  const frame = buildBodyFrame(m);
  if (!frame) return null;
  const { u, v } = planeAxes(frame, mode);
  const uh = horizontalOf(mode === 'front' ? frame.lr : frame.fwd);

  // same conventions as the 2D angles: flexion 0° = straight, shoulder elevation 0° = arm along the trunk
  const out = {
    EL: ok3D(m, 'left_shoulder','left_elbow','left_wrist')
      ? angleOnPlane(m.left_shoulder, m.left_elbow, m.left_wrist, u, v) : NaN,
    ER: ok3D(m, 'right_shoulder','right_elbow','right_wrist')
      ? angleOnPlane(m.right_shoulder, m.right_elbow, m.right_wrist, u, v) : NaN,
    KL: ok3D(m, 'left_hip','left_knee','left_ankle')
      ? angleOnPlane(m.left_hip, m.left_knee, m.left_ankle, u, v) : NaN,
    KR: ok3D(m, 'right_hip','right_knee','right_ankle')
      ? angleOnPlane(m.right_hip, m.right_knee, m.right_ankle, u, v) : NaN,
    HL: ok3D(m, 'left_shoulder','left_hip','left_knee')
      ? angleOnPlane(m.left_shoulder, m.left_hip, m.left_knee, u, v) : NaN,
    HR: ok3D(m, 'right_shoulder','right_hip','right_knee')
      ? angleOnPlane(m.right_shoulder, m.right_hip, m.right_knee, u, v) : NaN,
    AL: ok3D(m, 'left_elbow','left_shoulder','left_hip')
      ? 180 - angleOnPlane(m.left_elbow, m.left_shoulder, m.left_hip, u, v) : NaN,
    AR: ok3D(m, 'right_elbow','right_shoulder','right_hip')
      ? 180 - angleOnPlane(m.right_elbow, m.right_shoulder, m.right_hip, u, v) : NaN,
    TL: (m.left_shoulder && m.left_hip)
      ? inclinationOnPlane(m.left_hip, m.left_shoulder, uh) : NaN,
    TR: (m.right_shoulder && m.right_hip)
      ? inclinationOnPlane(m.right_hip, m.right_shoulder, uh) : NaN,
  };

  return { angles: out };
}
