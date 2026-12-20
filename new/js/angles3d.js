// js/angles3d.js
// True 3D joint angles from a pose model's 3D landmarks (BlazePose's pose.keypoints3D through TF.js pose-detection:
// metres, origin between the hips), with the angle keys and conventions of js/angles.js bodyAngles2D, so the rep
// counter takes them as they are:
//   EL/ER, KL/KR, HL/HR – elbow, knee, hip flexion: 0° = straight
//   AL/AR               – shoulder elevation: upper arm against the trunk axis pointing down
//   TL/TR               – trunk inclination from vertical (both the same, from the trunk midline)
// Each angle is the angle between the two segment vectors in space, so it does not depend on the camera's view or on a
// chosen body plane (js/plane3d.js projects on one plane instead, and counts worse: bench/model3d-bench.js).
// Vertical. The landmarks' own frame is not reliably upright: BlazePose lite turns the whole body over now and then
// (Mendeley dev: the shoulders below the hips in 40–86% of the frames of some squats and rows, the person standing),
// which leaves the joint angles as they are but not the trunk's lean against the world's -y. With the 2D keypoints
// of the same pose, vertical comes from the picture instead: the direction in the landmarks' frame that the camera
// shows as straight down (a weak-perspective fit of the 3D landmarks to the 2D keypoints), which assumes a level
// camera, as the 2D angles do. Without them, the landmarks' -y.
// The counter's confidences stay those of the 2D keypoints (angles.js angleConfidence(pose)). Pure: no state, no store.

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const neg = (a) => ({ x: -a.x, y: -a.y, z: -a.z });
const between = (u, v) => {
  const n1 = Math.hypot(u.x, u.y, u.z), n2 = Math.hypot(v.x, v.y, v.z);
  if (n1 < 1e-6 || n2 < 1e-6) return NaN;
  return Math.acos(clamp((u.x * v.x + u.y * v.y + u.z * v.z) / (n1 * n2), -1, 1)) * 180 / Math.PI;
};

/**
 * The direction, in the 3D landmarks' frame, that the picture shows as straight down: the image-y row of the linear
 * map that best takes the landmarks (centred) to their 2D keypoints (centred), least squares. Null with fewer than 5
 * keypoints seen in both, or landmarks too flat to tell.
 */
function pictureDown(m, keypoints, thr) {
  const P = [], q = [];
  for (const k of keypoints ?? []) {
    const L = m[k?.name];
    if (!L || !Number.isFinite(k.y) || !((k.score ?? 1) > thr) || !((L.score ?? 1) > thr)) continue;
    P.push(L);
    q.push(k.y);
  }
  const n = P.length;
  if (n < 5) return null;
  const c = P.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n, z: s.z + p.z / n }), { x: 0, y: 0, z: 0 });
  const qc = q.reduce((s, v) => s + v / n, 0);
  // normal equations: A r = b, A = Σ P Pᵀ, b = Σ (y − ȳ) P
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  P.forEach((p, i) => {
    const v = [p.x - c.x, p.y - c.y, p.z - c.z];
    for (let r = 0; r < 3; r++) {
      b[r] += (q[i] - qc) * v[r];
      for (let s = 0; s < 3; s++) A[r][s] += v[r] * v[s];
    }
  });
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
    + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det(A), tr = A[0][0] + A[1][1] + A[2][2];
  if (!(Math.abs(D) > 1e-6 * tr ** 3)) return null;
  // Cramer's rule
  const r = [0, 1, 2].map((col) => det(A.map((row, i) => row.map((v, j) => (j === col ? b[i] : v)))) / D);
  return Math.hypot(...r) > 0 ? { x: r[0], y: r[1], z: r[2] } : null;
}

/**
 * @param {{ name: string, x: number, y: number, z: number, score?: number }[]} keypoints3D
 * @param {number} thr keypoints at or under this score are not used (as store.SCORE_THR for the 2D angles)
 * @param {{ name: string, x: number, y: number, score?: number }[]|null} keypoints the same pose's 2D keypoints
 *   (pixels, y down), for vertical; null: the landmarks' -y
 * @returns {object|null} { EL, ER, KL, KR, HL, HR, AL, AR, TL, TR } in degrees (NaN where unknown); null without landmarks
 */
export function bodyAngles3D(keypoints3D, thr = 0.3, keypoints = null) {
  if (!keypoints3D?.length) return null;
  const m = {};
  for (const k of keypoints3D) if (k && Number.isFinite(k.x) && Number.isFinite(k.y) && Number.isFinite(k.z)) m[k.name] = k;
  const ok = (...names) => names.every((n) => m[n] && (m[n].score ?? 1) > thr);
  const down = (keypoints && pictureDown(m, keypoints, thr)) || { x: 0, y: 1, z: 0 };
  // the trunk axis (hip → shoulder): each side's shoulder–hip vector weighted by its scores, as bodyAngles2D
  let w = 0;
  const axis = { x: 0, y: 0, z: 0 };
  for (const s of ['left', 'right']) {
    if (!ok(`${s}_shoulder`, `${s}_hip`)) continue;
    const ws = Math.min(m[`${s}_shoulder`].score ?? 1, m[`${s}_hip`].score ?? 1), v = sub(m[`${s}_shoulder`], m[`${s}_hip`]);
    axis.x += ws * v.x; axis.y += ws * v.y; axis.z += ws * v.z; w += ws;
  }
  const up = w > 0 ? { x: axis.x / w, y: axis.y / w, z: axis.z / w } : null;
  const out = {};
  for (const [S, s] of [['L', 'left'], ['R', 'right']]) {
    const k = (n) => m[`${s}_${n}`];
    const flex = (a, b, c) => (ok(`${s}_${a}`, `${s}_${b}`, `${s}_${c}`) ? 180 - between(sub(k(a), k(b)), sub(k(c), k(b))) : NaN);
    out[`E${S}`] = flex('shoulder', 'elbow', 'wrist');
    out[`K${S}`] = flex('hip', 'knee', 'ankle');
    out[`H${S}`] = up && ok(`${s}_hip`, `${s}_knee`) ? 180 - between(up, sub(k('knee'), k('hip'))) : NaN;
    // with no trunk the arm is measured against straight down, as bodyAngles2D does
    const armRef = up ? neg(up) : down;
    out[`A${S}`] = ok(`${s}_shoulder`, `${s}_elbow`) ? between(sub(k('elbow'), k('shoulder')), armRef) : NaN;
    out[`T${S}`] = up ? between(up, neg(down)) : NaN;
  }
  return out;
}

// the 13 keypoints the benches measured with (tools/stock-pose.mjs and tools/real-pose.mjs keep these, as csv.js):
// BlazePose's other 20 (face, hands, feet) would also enter the fit for vertical
const BODY = new Set(['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle']);

/** The angles of a pose from its 3D landmarks (vertical from its 2D keypoints), or null when the model gave none
 *  (MoveNet: use the 2D angles). Only the 13 body keypoints are used, as in the benches. */
export function poseAngles3D(pose, thr = 0.3) {
  if (!pose?.keypoints3D?.length) return null;
  const body = (list) => list?.filter((k) => BODY.has(k?.name)) ?? null;
  return bodyAngles3D(body(pose.keypoints3D), thr, body(pose.keypoints));
}

/** Whether a pose is upside down in the picture: its trunk (hips → shoulders, keypoints above 0.3) points more than
 *  120° from up. BlazePose's tracker now and then turns the person over and keeps tracking so (tools/stock-pose.mjs
 *  --unflip resets the detector after such a frame). */
export function upsideDown(pose) {
  const k = Object.fromEntries((pose?.keypoints ?? []).filter((p) => p.score > 0.3).map((p) => [p.name, p]));
  const mid = (a, b) => (k[a] && k[b] ? { x: (k[a].x + k[b].x) / 2, y: (k[a].y + k[b].y) / 2 } : k[a] ?? k[b]);
  const s = mid('left_shoulder', 'right_shoulder'), h = mid('left_hip', 'right_hip');
  return !!s && !!h && s.y - h.y > 0.5 * Math.hypot(s.x - h.x, s.y - h.y);
}
