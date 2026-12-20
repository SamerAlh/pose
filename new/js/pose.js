import { store } from './store.js';
import { toast } from './toast.js';
import { computeAngles, bodyAngles2D, resetPlaneCalibration } from './angles.js';
import { drawSkeleton, drawAnglesOverlay, drawSkeletonStandalone } from './skeleton.js';
import { drawHud } from './hud.js';
import { graphPlotColumn, renderGraph } from './graph.js';
import { getConsensusPeriod } from './spectrum.js';
import { sampleTemplate } from './template.js';
import { computePlaneAngles3D } from './plane3d.js';
import { updateRPPG } from './rppg.js';
import { frameId, frameTime } from './frameClock.js';
import { makeRow } from './csv.js';
import { poseQuality, summarizeQuality, setupChecks, bodyYaw } from './quality.js';
import { createViewTracker, viewCorrection, calibrateStanding } from './calibration.js';
import { keepCalibration, lookingWho, noteStanding } from './who.js';
import { noteRepFrame, noteCameraFrame, renderRepCounter, setCounterPath } from './repCounterUI.js';
import { poseAngles3D, upsideDown } from './angles3d.js';

const RECENT_MS = 8000;
const recentFrames = [];

// the body's turn relative to the camera over the last seconds, for the view correction (calibration.js)
const viewTracker = createViewTracker();
export function resetView() {
  viewTracker.reset();
  store.view = null;
}

function emaAngles(raw, ema, alpha){
  if (!raw) return ema;
  if (!ema) {
    ema = {};
    for (const k of Object.keys(raw)) ema[k] = raw[k];
    return ema;
  }
  for (const k of Object.keys(raw)) {
    const val = raw[k];
    if (Number.isFinite(val)) {
      ema[k] = Number.isFinite(ema[k])
        ? (ema[k] * (1 - alpha) + alpha * val)
        : val;
    }
  }
  return ema;
}

// A model switch: the detection loop's frame under way (detecting) finishes before its detector is disposed, and
// frames that come while the new one loads leave the old one alone (retiring), instead of using it disposed.
let detecting = null, retiring = null;

/**
 * Initialize pose detector based on selected model
 * @param {string} modelType - 'blazepose-heavy', 'blazepose-lite', 'movenet-lightning', or 'movenet-thunder'
 * @param {{ smoothing?: boolean }} options - smoothing off for offline analysis (it adds lag; the timing engine filters)
 */
export async function initPoseDetector(modelType = 'movenet-lightning', options = {}) {
  retiring = store.detector;
  try { return await loadDetector(modelType, options); } finally { retiring = null; }
}

async function loadDetector(modelType, { smoothing = true } = {}) {
  if (store.els?.statusMsg) store.els.statusMsg.textContent = `Loading ${modelType}...`;
  if (store.detector) {
    await detecting;
    try { await store.detector.dispose(); } catch { }
  }

  // Store current model type (and with it the angles the rep counter counts on)
  store.currentModel = modelType;
  setCounterPath(counts3D() ? '3d' : '2d');

  if (modelType.startsWith('blazepose')) {
    const variant = modelType === 'blazepose-heavy' ? 'heavy' : 'lite';
    store.detector = await window.poseDetection.createDetector(
      window.poseDetection.SupportedModels.BlazePose,
      {
        runtime: 'mediapipe',
        solutionPath: 'https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5',
        modelType: variant,
        enableSmoothing: smoothing,
      }
    );
    const displayName = variant === 'heavy' ? 'BlazePose Heavy (33 pts)' : 'BlazePose Lite (33 pts)';
    if (store.els?.statusMsg) store.els.statusMsg.textContent = `${displayName} loaded (GPU)`;
    toast(`${displayName} loaded`);
  } else if (modelType.startsWith('movenet')) {
    const variant = modelType === 'movenet-lightning'
      ? window.poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING
      : window.poseDetection.movenet.modelType.SINGLEPOSE_THUNDER;

    store.detector = await window.poseDetection.createDetector(
      window.poseDetection.SupportedModels.MoveNet,
      {
        modelType: variant,
        enableSmoothing: smoothing,
      }
    );
    const displayName = modelType === 'movenet-lightning'
      ? 'MoveNet Lightning (17 pts, fastest)'
      : 'MoveNet Thunder (17 pts, balanced)';
    if (store.els?.statusMsg) store.els.statusMsg.textContent = `${displayName} loaded (GPU)`;
    toast(`${displayName} loaded`);
  }
}

/**
 * The model's 3D landmarks projected on the selected plane (side, front, or auto from the body orientation that
 * computeAngles last measured); null when the model gives no 3D landmarks.
 */
export function planeAngles(pose) {
  let mode = store.planeMode || 'side';
  if (mode === 'auto') {
    const front = store.planeOrientation?.frontness;
    const side = store.planeOrientation?.sideness;
    mode = Number.isFinite(front) && Number.isFinite(side) && front >= side ? 'front' : 'side';
  }
  return computePlaneAngles3D(pose, mode)?.angles ?? null;
}

/** Whether the rep counter counts on true 3D joint angles: with BlazePose Lite, the model it was measured with
 *  (bench/model3d-bench.js). Heavy is not measured, MoveNet gives no 3D landmarks: the 2D angles.
 *  Off: on exam2 (people never tuned on) 3D counting missed fewer reps but made more false counts and missed more
 *  side bends than 2D, so it failed the rule set before that exam. Every model counts on 2D angles. */
const COUNT_3D = false;
export const counts3D = () => COUNT_3D && store.currentModel === 'blazepose-lite';

/** The angles the rep counter gets for a frame: with counts3D, the pose's true 3D joint angles (js/angles3d.js), the
 *  frame's own angles when it has no 3D landmarks; else these angles. Only the counter's input: the angles shown and
 *  recorded stay the frame's own. */
export function counterAngles(pose, angles) {
  return (counts3D() && poseAngles3D(pose)) || angles;
}

/** With counts3D, after a frame whose pose is upside down in the picture the detector starts afresh (as
 *  tools/stock-pose.mjs --unflip), so the next frame finds the person again instead of tracking the turned pose. */
export async function unflip(pose, detector) {
  if (!counts3D() || !pose || !upsideDown(pose)) return;
  try { await detector?.reset?.(); } catch (err) { console.warn('detector reset', err); }
}

// Pose, angles and data capture for one frame (tFrame: the frame's own time; tVideo/now: the loop's clock).
async function detectFrame(v, tFrame, tVideo, now) {
  try {
    const tInfer = performance.now(), detector = store.detector;
    if (detector && detector === retiring) return;   // being replaced (initPoseDetector): no detection on it now
    const poses = await detector.estimatePoses(v);
    // the first call on a new detector compiles the GPU programs (seconds): keep it out of the readout
    if (perf.warmed === detector) { perf.dets++; perf.inferMs += performance.now() - tInfer; }
    perf.warmed = detector;
    const pose = (poses && poses[0]) ? poses[0] : null;
    await unflip(pose, detector);
    const cal = store.calibration;
    const quality = pose ? poseQuality(pose, v.videoWidth, v.videoHeight, cal?.wFront) : null;
    setupLog.push({ ms: now, quality });
    store.view = viewCorrection(viewTracker.update(tFrame, pose, cal), store.planeMode || 'side', cal, quality?.size);
    if (store.calibrating) noteCalibrationFrame(pose, quality, now);
    // someone standing straight, facing the camera: whose proportions are these (who.js)?
    else if (store.isCamera && lookingWho() && !calibrationProblem(pose, quality, null)) noteStanding(pose);

    if (pose) { store.lastPose = pose; store.lastGoodMs = now; }
    else if (!store.lastPose || now - (store.lastGoodMs ?? 0) > store.HOLD_MS) { store.lastPose = null; }

    // Angles + EMA smoothing
    if (store.lastPose) {
      // 2D angles with the view correction (also updates the segment scores)
      store.angRaw2D = computeAngles(store.lastPose, store.view);
      store.angEma2D = emaAngles(store.angRaw2D, store.angEma2D, store.EMA_ALPHA);

      // Optionally use model 3D planar angles as the active signal
      let activeRaw = store.angRaw2D;
      if (store.useModel3D) activeRaw = planeAngles(store.lastPose) ?? activeRaw;

      store.angRaw = activeRaw;
      store.angEma = emaAngles(store.angRaw, store.angEma, store.EMA_ALPHA);

      // rPPG (heart rate)
      if (store.rppg?.enabled) {
        updateRPPG(store.lastPose, store.els.video, tVideo, now);
      }

      // --- DATA CAPTURE ---
      // 1. Recording Mode: raw angles of this frame with its own time and confidence (a held pose is recorded
      //    as missing), so the timing analysis gets unsmoothed, correctly timed data
      if (store.isRecording) {
        const prev = store.recordedData[store.recordedData.length - 1];
        if (!store.isCamera && prev && tFrame < prev.t - 0.5) {
          // the video looped back to its start: a second pass would repeat the same reps
          store.stopRecording?.('Recording stopped at the end of the video');
        } else {
          store.recordedData.push(makeRow(tFrame, pose ? store.angRaw : null, pose, quality, store.useModel3D ? null : store.view));
        }
      }
      // 2. Learning Mode: smoothed angles, the same signal live matching compares against
      if (store.isLearning) {
        store.learningData.push({ t: +(tVideo.toFixed(3)), ...store.angEma });
      }

      // Buffer recent frames for snapshots
      recentFrames.push({
        t: tVideo,
        keypoints: store.lastPose.keypoints.map(k => ({ name: k.name, x: k.x, y: k.y, score: k.score })),
      });
      const tMin = tVideo - (RECENT_MS / 1000);
      while (recentFrames.length && recentFrames[0].t < tMin) recentFrames.shift();
    }
    // live rep count from this frame's own angles (a pose held from an earlier frame is not a new measurement)
    noteRepFrame(tFrame, pose ? counterAngles(pose, store.angRaw) : null, pose);
    // the camera coach: what about the camera set-up keeps the count from working (live camera only)
    if (store.isCamera) noteCameraFrame(tFrame, pose, v.videoWidth, v.videoHeight, pose ? store.angRaw2D : null, v);
  } catch (err) {
    console.warn('estimatePoses error:', err);
  }
}

export async function detectPoseLoop() {
  if (!store.isRunning) return;

  const now = performance.now();
  const v = store.els.video;
  const tVideo = store.isCamera
    ? (now - (store.startTime ?? now)) / 1000
    : v.currentTime;

  // --------- DETECTION ---------
  // Each new frame, when the model is free. Drawing waits for it: overlapping the two was measured to stutter on
  // integrated GPUs (both compete for the GPU). The frame's own timestamp is read before the (async) detection.
  const fid = frameId() ?? v.currentTime;
  if (v.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
    fid !== store.lastVF &&
    (now - (store.lastDetMs ?? 0)) >= (1000 / store.DETECT_HZ)) {
    store.lastDetMs = now;
    store.lastVF = fid;
    await (detecting = detectFrame(v, frameTime(tVideo), tVideo, now));
  }

  // --------- UI (MAIN CANVAS) ---------
  // video and skeleton every frame (cheap, and smooth); the panels at UI_HZ
  if (store.match?.enabled && store.template && store.angEma) {
    const refKey = store.template.refKey;
    const phi = updatePhase(tVideo, store.angEma[refKey]);

    const KEYS = ['AL', 'AR', 'EL', 'ER', 'HL', 'HR', 'KL', 'KR', 'TL', 'TR'];
    const sev = {};
    for (const k of KEYS) {
      const { target, std } = sampleTemplate(k, phi);
      const live = store.angEma[k];
      if (Number.isFinite(target) && Number.isFinite(live)) {
        const err = live - target;
        sev[k] = colorForError(err, target, std, store.template.tolDeg);
      } else {
        sev[k] = 'warn';
      }
    }
    drawColoredSkeletonOnVideo(store.lastPose, sev);
  } else {
    drawSkeleton(store.lastPose);
    if (store.showAngles) drawAnglesOverlay(store.lastPose);
  }

  if ((now - (store.lastUIms ?? 0)) >= (1000 / store.UI_HZ)) {
    drawHud();
    updateHRUI();
    updateSetupChecks(now);
    renderRepCounter();
    store.lastUIms = now;
  }
  notePerf(now);

  // --------- HISTORY / GRAPH / SNAPSHOTS ---------
  if ((now - (store.lastHistMs ?? 0)) >= (1000 / store.HIST_HZ)) {
    if (!store.rows) store.rows = [];
    const row = { t: +(tVideo.toFixed(3)), ...(store.angEma || {}) };
    store.rows.push(row);

    if (store.isCamera) {
      while (store.rows.length && (row.t - store.rows[0].t > store.WINDOW_S)) store.rows.shift();
    } else if (store.rows.length > store.MAX_ROWS) {
      store.rows.shift();
    }

    graphPlotColumn(row);
    renderGraph();

    // the snapshot search runs a 10-joint spectrum: once a second is plenty for two still images
    if (now - (store.lastSnapMs ?? 0) >= 1000) {
      trySnapshots();
      store.lastSnapMs = now;
    }

    store.lastHistMs = now;
  }

  store.rafId = requestAnimationFrame(detectPoseLoop);
}

// --- Helpers ---

// Live performance, shown once a second: detection rate, model time per frame, display rate and the GPU in use.
const perf = { t0: 0, frames: 0, dets: 0, inferMs: 0, warmed: null };
function notePerf(now) {
  perf.frames++;
  if (!perf.t0) perf.t0 = now;
  const dt = now - perf.t0;
  if (dt < 1000) return;
  const el = store.els.perfMsg;
  if (el) {
    el.textContent = perf.warmed !== store.detector
      ? `Warming up the model… · GPU: ${store.gpuName || 'unknown'}`
      : `Detection ${(1000 * perf.dets / dt).toFixed(0)}/s · model `
        + `${perf.dets ? (perf.inferMs / perf.dets).toFixed(0) + ' ms' : '–'} per frame · `
        + `display ${(1000 * perf.frames / dt).toFixed(0)} fps · GPU: ${store.gpuName || 'unknown'}`;
  }
  Object.assign(perf, { t0: now, frames: 0, dets: 0, inferMs: 0 });
}

// Camera setup check from the last second of detections: view of the selected plane, framing, size, keypoints.
const SETUP_MS = 1000;
const SETUP_ICON = { good: '✓', warn: '⚠', bad: '✗', hint: 'ℹ' };
const setupLog = [];
function updateSetupChecks(now) {
  while (setupLog.length && setupLog[0].ms < now - SETUP_MS) setupLog.shift();
  const el = store.els.setupMsg;
  if (!el || !setupLog.length) return;
  const checks = setupChecks(summarizeQuality(setupLog.map((e) => e.quality)), store.view,
    { use3D: store.useModel3D, calibrated: !!store.calibration, calibrating: !!store.calibrating });
  const key = checks.map((c) => c.level + c.text).join('|');
  if (key === el.dataset.key) return;   // unchanged: leave the DOM alone
  el.dataset.key = key;
  el.replaceChildren(...checks.map((c) => {
    const s = document.createElement('span');
    s.className = `check ${c.level}`;
    s.textContent = `${SETUP_ICON[c.level]} ${c.text}`;
    return s;
  }));
}

export function clearSetupChecks() {
  setupLog.length = 0;
  const el = store.els.setupMsg;
  if (el) { el.replaceChildren(); delete el.dataset.key; }
}

// ---------- Calibration ----------
// About 2 s of the person standing still, facing the camera, arms relaxed and legs straight; calibrateStanding turns
// the frames into the person's own proportions. Each frame is checked first, and the current problem is shown.
const CAL_FRAMES = 40, CAL_MAX_MS = 15000;

export function startCalibration() {
  store.calibrating = { poses: [], started: performance.now(), problems: {}, last: null };
}

export function cancelCalibration() {
  store.calibrating = null;
}

// how far the trunk moved between two frames, relative to its length
function trunkShift(a, b) {
  const mid = (p, part) => {
    const l = p.keypoints.find((k) => k.name === `left_${part}`), r = p.keypoints.find((k) => k.name === `right_${part}`);
    return l && r ? { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 } : null;
  };
  const ha = mid(a, 'hip'), hb = mid(b, 'hip'), sa = mid(a, 'shoulder'), sb = mid(b, 'shoulder');
  if (!ha || !hb || !sa || !sb) return Infinity;
  const len = Math.hypot(sa.x - ha.x, sa.y - ha.y);
  return len > 1 ? Math.max(Math.hypot(ha.x - hb.x, ha.y - hb.y), Math.hypot(sa.x - sb.x, sa.y - sb.y)) / len : Infinity;
}

// What keeps this frame from being used for the calibration (null: usable).
function calibrationProblem(pose, q, prev) {
  if (!pose || !q) return 'step into the frame';
  if (q.inFrame < 0.99) return 'whole body in the frame, please (step back)';
  if (q.conf < 0.5) return 'keypoints unclear: more light, plain background';
  const m = {};
  pose.keypoints.forEach((k) => { m[k.name] = k; });
  // facing: wide enough even for a slim build, and the nose between the shoulders (head straight)
  if (!(bodyYaw(pose) <= 40)) return 'face the camera';
  const { nose, left_shoulder: ls, right_shoulder: rs } = m;
  if (nose?.score >= 0.5 && Math.abs(nose.x - (ls.x + rs.x) / 2) > 0.25 * Math.abs(ls.x - rs.x) / 2) return 'face the camera, head straight';
  const a = bodyAngles2D(pose);
  if (a.KL > 15 || a.KR > 15) return 'straighten your legs';
  if (a.TL > 10) return 'stand upright';
  if (a.EL > 30 || a.ER > 30) return 'let your arms hang relaxed';
  if (prev && trunkShift(prev, pose) > 0.03) return 'hold still';
  return null;
}

function noteCalibrationFrame(pose, quality, now) {
  const c = store.calibrating;
  const problem = calibrationProblem(pose, quality, c.last);
  if (problem) c.problems[problem] = (c.problems[problem] || 0) + 1;
  else c.poses.push(pose);
  if (pose) c.last = pose;
  const pct = Math.round(100 * c.poses.length / CAL_FRAMES);
  if (store.els.statusMsg) store.els.statusMsg.textContent = `Calibrating ${pct}%${problem ? ` – ${problem}` : ' – hold still'}`;
  if (c.poses.length >= CAL_FRAMES) finishCalibration();
  else if (now - c.started > CAL_MAX_MS) finishCalibration();
}

function finishCalibration() {
  const c = store.calibrating;
  store.calibrating = null;
  const cal = calibrateStanding(c.poses);
  if (c.poses.length >= CAL_FRAMES / 2 && cal.ok) {
    store.calibration = {
      wFront: +cal.wFront.toFixed(4), spread: +cal.spread.toFixed(4), frames: cal.frames,
      lengths: Object.fromEntries(Object.entries(cal.lengths).map(([k, v]) => [k, +v.toFixed(4)])),
      created: new Date().toISOString(), model: store.currentModel,
    };
    resetPlaneCalibration();
    viewTracker.reset();   // measure the view again with the person's own proportions
    if (store.els.statusMsg) store.els.statusMsg.textContent = 'Calibrated';
    // kept with the person training: their own proportions, used whenever they train
    keepCalibration(store.calibration)
      .then((who) => toast(`Calibrated ${who}`, 'ok', 5000))
      .catch(() => toast('Calibrated (it could not be saved: kept for this visit only)', 'error', 5000));
  } else {
    const worst = Object.entries(c.problems).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (store.els.statusMsg) store.els.statusMsg.textContent = 'Calibration failed';
    toast(`Calibration failed${worst ? ` (most often: ${worst})` : ''} – try again`, 'error', 5000);
  }
}

// Bones coloured in live match; each takes the worst status of the angles it belongs to.
const MATCH_SEGMENTS = [
  [['left_hip', 'left_knee'], ['KL', 'HL']],
  [['left_knee', 'left_ankle'], ['KL']],
  [['right_hip', 'right_knee'], ['KR', 'HR']],
  [['right_knee', 'right_ankle'], ['KR']],
  [['left_shoulder', 'left_elbow'], ['EL', 'AL']],
  [['left_elbow', 'left_wrist'], ['EL']],
  [['right_shoulder', 'right_elbow'], ['ER', 'AR']],
  [['right_elbow', 'right_wrist'], ['ER']],
  [['left_shoulder', 'left_hip'], ['HL', 'AL', 'TL']],
  [['right_shoulder', 'right_hip'], ['HR', 'AR', 'TR']],
];
const SEVERITY = { good: 0, warn: 1, bad: 2 };

function drawColoredSkeletonOnVideo(pose, severity) {
  const { canvas, ctx, video } = store.els;
  if (!ctx || !canvas || !video) return;

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  if (pose) {
    const thr = store.SCORE_THR || 0.3;
    const map = {}; pose.keypoints.forEach(k => map[k.name] = k);

    const pick = (tag) => tag === 'good' ? '#4dff88' : (tag === 'warn' ? '#ffd166' : '#ff6b6b');

    ctx.lineWidth = 4;
    for (const [[a, b], keys] of MATCH_SEGMENTS) {
      const tag = keys.map((k) => severity[k] || 'warn').reduce((worst, s) => (SEVERITY[s] > SEVERITY[worst] ? s : worst), 'good');
      const A = map[a], B = map[b];
      if (!A || !B || A.score < thr || B.score < thr) continue;
      ctx.strokeStyle = pick(tag);
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
    }

    ctx.fillStyle = '#ffffff';
    for (const k of pose.keypoints) {
      if (k.score < thr) continue;
      ctx.beginPath(); ctx.arc(k.x, k.y, 3, 0, 2 * Math.PI); ctx.fill();
    }
  }

  ctx.restore();
}

function updatePhase(tVideo, refAngle) {
  const m = store.match; if (!m) return 0;
  const T = store.template?.T_avg || m.T || 1.0;

  const CROSS = 90, HYST = 3;
  let s = m.state || 0;
  if (s === 0) {
    if (refAngle >= CROSS + 1) s = +1;
    else if (refAngle <= CROSS - 1) s = -1;
  } else if (s === +1) {
    if (refAngle <= CROSS - HYST) s = -1;
  } else if (s === -1) {
    if (refAngle >= CROSS + HYST) s = +1;
  }
  m.state = s;

  if (m.lastT == null) m.lastT = tVideo;
  const dt = Math.max(0, tVideo - m.lastT);
  m.lastT = tVideo;

  m.phase = (m.phase || 0) + (dt / T);
  if (m.phase >= 1) m.phase -= Math.floor(m.phase);
  if (m.phase < 0) m.phase = (m.phase % 1 + 1) % 1;

  return m.phase;
}

function colorForError(degErr, target, std, tolBase = 5) {
  const tol = Math.max(tolBase, std || 0);
  const band5 = Math.max(tolBase, 0.05 * Math.max(10, target || 10));
  const thrGood = Math.max(tol, band5);
  const aerr = Math.abs(degErr);
  if (aerr <= thrGood * 0.5) return 'good';
  if (aerr <= thrGood * 1.2) return 'warn';
  return 'bad';
}

function trySnapshots() {
  const rows = store.rows || [];
  if (rows.length < 8) return;

  const { period, agree } = getConsensusPeriod(rows);
  if (!agree || !Number.isFinite(period)) return;

  const recentRows = rows.slice(-200);
  const kl = recentRows
    .map(r => ({ t: r.t, v: r.KL }))
    .filter(r => Number.isFinite(r.v));
  if (kl.length < 7) return;

  const iMax = findRecentExtremum(kl, 'max');
  const iMin = findRecentExtremum(kl, 'min');
  if (iMax < 0 || iMin < 0) return;

  const wellSeparated = Math.abs(kl[iMax].t - kl[iMin].t) >= 0.4 * period;
  if (!wellSeparated) return;

  const maxPose = nearestPose(recentFrames, kl[iMax].t);
  const minPose = nearestPose(recentFrames, kl[iMin].t);

  if (maxPose && store.els.snapMaxCtx) {
    drawSkeletonStandalone(
      store.els.snapMaxCtx,
      store.els.snapMax.width,
      store.els.snapMax.height,
      maxPose.keypoints,
      { title: `t≈${kl[iMax].t.toFixed(2)} s` }
    );
  }
  if (minPose && store.els.snapMinCtx) {
    drawSkeletonStandalone(
      store.els.snapMinCtx,
      store.els.snapMin.width,
      store.els.snapMin.height,
      minPose.keypoints,
      { title: `t≈${kl[iMin].t.toFixed(2)} s` }
    );
  }
}

function findRecentExtremum(arr, kind) {
  for (let i = arr.length - 3; i >= 2; i--) {
    const a = arr[i - 1].v, b = arr[i].v, c = arr[i + 1].v;
    const isMax = (b >= a && b >= c);
    const isMin = (b <= a && b <= c);
    if ((kind === 'max' && isMax) || (kind === 'min' && isMin)) return i;
  }
  return -1;
}

function nearestPose(buf, t) {
  if (!buf.length) return null;
  let best = null, bestDt = 1e9;
  for (const f of buf) {
    const dt = Math.abs(f.t - t);
    if (dt < bestDt) { best = f; bestDt = dt; }
  }
  return (bestDt <= 0.2) ? best : null;
}

function updateHRUI(){
  const E = store.els;
  const r = store.rppg;
  if (!E || !r) return;
  if (!r.enabled) {
    if (E.hrValue) E.hrValue.textContent = '--';
    if (E.hrQuality) E.hrQuality.textContent = '--';
    if (E.hrMeterFill) E.hrMeterFill.style.width = '0%';
    return;
  }
  if (E.hrValue) E.hrValue.textContent = Number.isFinite(r.bpm) ? r.bpm.toFixed(0) : '--';
  const q = Math.round((r.quality || 0) * 100);
  if (E.hrQuality) E.hrQuality.textContent = Number.isFinite(r.bpm) ? `${q}%` : '--';
  if (E.hrMeterFill) E.hrMeterFill.style.width = `${q}%`;
}
