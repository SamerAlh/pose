// js/quality.js
// Measurement quality of one pose: how the body is turned relative to the camera (so how well 2D angles show the
// selected plane), whether the body is inside the frame, how large it appears and how confident the keypoints are.
// Stateless: a frame gets the same values live, in frame-by-frame video analysis and when re-analysed.

const LEFT = ['left_shoulder', 'left_elbow', 'left_wrist', 'left_hip', 'left_knee', 'left_ankle'];
const RIGHT = LEFT.map((k) => k.replace('left_', 'right_'));
const BODY = [...LEFT, ...RIGHT];

// (shoulder width + hip width) / trunk length in the image when facing the camera: about 0.95–1.3 for adults. Turned
// by yaw the widths shrink by cos(yaw). Without a calibration (calibration.js) the low end of the range is used, so
// slim people facing the camera still read as facing; broad builds then read slightly more frontal than they are.
export const W_FRONT_DEFAULT = 1.1;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const deg = (r) => r * 180 / Math.PI;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
function median(a) {
  const s = a.filter(isNum).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}
function byName(pose) {
  const m = {};
  (pose?.keypoints || []).forEach((k) => { m[k.name] = k; });
  return m;
}

/**
 * How far the body is turned from facing the camera in this frame: 0° facing … 90° side-on. With the person's own
 * width ratio (calibration) about ±3°, with average proportions about ±10–15°; leaning toward the camera reads as
 * more frontal (calibration.js yawFromWidths uses upright frames only).
 */
export function bodyYaw(pose, wFront = W_FRONT_DEFAULT) {
  const m = byName(pose);
  const ls = m.left_shoulder, rs = m.right_shoulder, lh = m.left_hip, rh = m.right_hip;
  if (![ls, rs, lh, rh].every((k) => k && k.score > 0.15)) return NaN;
  const trunk = Math.hypot((ls.x + rs.x - lh.x - rh.x) / 2, (ls.y + rs.y - lh.y - rh.y) / 2);
  if (!(trunk > 1)) return NaN;
  const w = (Math.hypot(ls.x - rs.x, ls.y - rs.y) + Math.hypot(lh.x - rh.x, lh.y - rh.y)) / trunk;
  return deg(Math.acos(clamp(w / wFront, 0, 1)));
}

/**
 * @returns {{ yaw: number, inFrame: number, size: number, conf: number }}
 *   yaw: see bodyYaw; inFrame: share of the 12 body keypoints inside the image; size: the body's extent as a share
 *   of the frame (height or width, whichever it fills more); conf: median keypoint score of the better-seen side
 *   (side-on, the far side is hidden by design)
 */
export function poseQuality(pose, width, height, wFront = W_FRONT_DEFAULT) {
  const kps = pose?.keypoints || [], m = byName(pose);
  const margin = 0.01 * Math.max(width, height);
  const inside = BODY.filter((k) => m[k] && m[k].x >= margin && m[k].x <= width - margin
    && m[k].y >= margin && m[k].y <= height - margin).length;
  const xs = kps.map((k) => k.x), ys = kps.map((k) => k.y);
  const extent = kps.length
    ? Math.max((Math.max(...xs) - Math.min(...xs)) / width, (Math.max(...ys) - Math.min(...ys)) / height) : NaN;
  const sideConf = (keys) => median(keys.map((k) => m[k]?.score ?? 0));
  return {
    yaw: bodyYaw(pose, wFront),
    inFrame: inside / BODY.length,
    size: Math.min(1, extent),
    conf: Math.max(sideConf(LEFT), sideConf(RIGHT)),
  };
}

/** Degrees the body is turned away from the ideal view for the plane: side-on 90°, front 0°, auto the nearer one. */
export function viewOffset(yaw, plane) {
  if (!isNum(yaw)) return NaN;
  if (plane === 'front') return yaw;
  if (plane === 'side') return 90 - yaw;
  return Math.min(yaw, 90 - yaw);
}

/**
 * Largest error of a 2D joint angle when one image axis is scaled by k relative to the other: each segment's
 * direction turns by up to atan(1/√k) − atan(√k), and the two segments of a joint can err in opposite directions.
 */
export function scaleErrorBound(k) {
  if (!(k > 0)) return NaN;
  const r = Math.sqrt(k);
  return 2 * deg(Math.abs(Math.atan(1 / r) - Math.atan(r)));
}

/**
 * Largest error of an uncorrected 2D joint angle when its plane is turned `offset` degrees away from the image
 * plane (the horizontal axis shrinks by cos(offset)): 10° → 0.9°, 20° → 3.6°, 30° → 8°, 45° → 20° (matches
 * bench/angles-bench.js, e.g. knee range in a squat filmed 30° off side-on: −8°).
 */
export function projectionErrorBound(offset) {
  if (!isNum(offset)) return NaN;
  return scaleErrorBound(Math.cos(clamp(offset, 0, 90) * Math.PI / 180));
}

/** Typical quality over recent frames (null entries: no person); null when the person was mostly not found. */
export function summarizeQuality(samples) {
  const found = samples.filter(Boolean);
  if (!found.length || found.length < 0.5 * samples.length) return null;
  const med = (key) => median(found.map((q) => q[key]));
  return { yaw: med('yaw'), inFrame: med('inFrame'), size: med('size'), conf: med('conf') };
}

/**
 * Setup check for live use: [{ level: 'good' | 'warn' | 'bad' | 'hint', text }].
 * @param q - summarizeQuality of the last second
 * @param view - calibration.js viewCorrection: the body's turn, whether angles are corrected, the error left
 * @param opts - { use3D, calibrated, calibrating }
 */
export function setupChecks(q, view, { use3D = false, calibrated = false, calibrating = false } = {}) {
  if (!q) return [{ level: 'bad', text: 'No person detected' }];
  const out = [];
  const off = view?.offset, sideOn = view?.plane === 'side' || (view?.plane !== 'front' && view?.yaw >= 45);
  const name = sideOn ? 'Side view' : 'Front view', hint = sideOn ? 'turn sideways to the camera' : 'face the camera';
  const turned = `turned ~${5 * Math.round(off / 5)}° away`;
  if (calibrating) out.push({ level: 'hint', text: 'Calibrating – face the camera, arms relaxed, legs straight, hold still' });
  else if (!isNum(off)) out.push({ level: 'warn', text: 'View unknown (trunk not seen)' });
  else if (use3D) {
    out.push(off <= 25 ? { level: 'good', text: name }
      : { level: 'warn', text: `${name}: ${turned}, 3D angles rely more on estimated depth – ${hint}` });
  } else if (view.residual <= 3) {
    out.push({ level: 'good', text: view.corrected ? `${name}: ${turned}, corrected` : name });
  } else if (view.corrected || view.atEstimate <= 3) {
    // the view is fine or corrected; what is left comes from the uncertainty of the turn
    out.push({ level: view.residual <= 6 ? 'warn' : 'bad',
      text: `${name}${view.corrected ? `: ${turned}, corrected` : ''}; angles could still be up to ${Math.round(view.residual)}° off – ${calibrated ? hint : 'calibrate for an exact view'}` });
  } else {
    const howFar = view.residual <= 45 ? ` (up to ${Math.round(view.residual)}° off)` : '';
    out.push({ level: 'bad', text: `${name}: ${turned}, too far to correct${howFar} – ${hint}` });
  }
  if (!use3D && !calibrating) {
    if (calibrated) out.push({ level: 'good', text: 'Calibrated' });
    else out.push({ level: off > 10 ? 'warn' : 'hint', text: 'Not calibrated – press 📏 Calibrate (2 s facing the camera)' });
  }
  if (q.inFrame >= 0.99) out.push({ level: 'good', text: 'Whole body in frame' });
  else out.push({ level: 'bad', text: 'Body partly out of frame – step back or move the camera' });
  const pct = 5 * Math.round(20 * q.size);
  if (q.size >= 0.5) out.push({ level: 'good', text: `Size ${pct}% of frame` });
  else out.push({ level: q.size >= 0.3 ? 'warn' : 'bad', text: `Small in frame (${pct}%) – move closer` });
  if (q.conf >= 0.6) out.push({ level: 'good', text: 'Keypoints clear' });
  else out.push({ level: q.conf >= 0.4 ? 'warn' : 'bad', text: 'Keypoints unsure – more light, plain background, fitted clothes' });
  return out;
}
