import { store } from './store.js';
import { toast } from './toast.js';
import { computeAngles } from './angles.js';
import { drawSkeleton, drawAnglesOverlay, drawSkeletonStandalone } from './skeleton.js';
import { drawHud } from './hud.js';
import { graphPlotColumn, renderGraph } from './graph.js';
import { updateFFT, getConsensusPeriod } from './spectrum.js';
import { sampleTemplate } from './template.js';

const RECENT_MS = 8000; 
const recentFrames = []; 

export async function initBlazePoseMediaPipe() {
  if (store.els?.statusMsg) store.els.statusMsg.textContent = 'Loading BlazePose (MediaPipe)...';
  if (store.detector) { try { await store.detector.dispose(); } catch {} }

  store.detector = await window.poseDetection.createDetector(
    window.poseDetection.SupportedModels.BlazePose,
    {
      runtime: 'mediapipe',
      solutionPath: 'https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5',
      modelType: 'lite', // 'lite' is best for speed, especially on mobile/webgl
      enableSmoothing: true,
    }
  );
  if (store.els?.statusMsg) store.els.statusMsg.textContent = 'BlazePose loaded.';
  toast('BlazePose loaded');
}

export async function detectPoseLoop(){
  if (!store.isRunning) return;

  const now = performance.now();
  const v = store.els.video;
  const tVideo = store.isCamera
    ? (now - (store.startTime ?? now)) / 1000
    : v.currentTime;

  // --------- DETECTION ---------
  if (v.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
      v.currentTime !== store.lastVF &&
      (now - (store.lastDetMs ?? 0)) >= (1000 / store.DETECT_HZ)) {

    store.lastDetMs = now;
    try{
      const poses = await store.detector.estimatePoses(v);
      const pose = (poses && poses[0]) ? poses[0] : null;

      if (pose){ store.lastPose = pose; store.lastGoodMs = now; }
      else if (!store.lastPose || now - (store.lastGoodMs ?? 0) > store.HOLD_MS){ store.lastPose = null; }

      store.lastVF = v.currentTime;

      // Angles + EMA smoothing
      if (store.lastPose){
        store.angRaw = computeAngles(store.lastPose);

        if (!store.angEma){
          store.angEma = {};
          for (const k of Object.keys(store.angRaw)) store.angEma[k] = store.angRaw[k];
        } else {
          for (const k of Object.keys(store.angRaw)){
            const val = store.angRaw[k];
            if (Number.isFinite(val)){
              store.angEma[k] = Number.isFinite(store.angEma[k])
                ? (store.angEma[k]*(1 - store.EMA_ALPHA) + store.EMA_ALPHA*val)
                : val;
            }
          }
        }

        // --- DATA CAPTURE ---
        // Create current row data
        const currentRow = { t: +(tVideo.toFixed(3)), ...store.angEma };

        // 1. Recording Mode
        if (store.isRecording) {
          store.recordedData.push(currentRow);
        }
        // 2. Learning Mode
        if (store.isLearning) {
          store.learningData.push(currentRow);
        }

        // Buffer recent frames for snapshots
        recentFrames.push({
          t: tVideo,
          keypoints: store.lastPose.keypoints.map(k => ({ name:k.name, x:k.x, y:k.y, score:k.score })),
        });
        const tMin = tVideo - (RECENT_MS/1000);
        while (recentFrames.length && recentFrames[0].t < tMin) recentFrames.shift();
      }
    }catch(err){
      console.warn('estimatePoses error:', err);
    }
  }

  // --------- UI (MAIN CANVAS) ---------
  if ((now - (store.lastUIms ?? 0)) >= (1000 / store.UI_HZ)){
    if (store.match?.enabled && store.template && store.angEma){
      const refKey = store.template.refKey;
      const phi = updatePhase(tVideo, store.angEma[refKey]);

      const KEYS = ['AL','AR','EL','ER','HL','HR','KL','KR','TL','TR'];
      const sev = {};
      for (const k of KEYS){
        const { target, std } = sampleTemplate(k, phi);
        const live = store.angEma[k];
        if (Number.isFinite(target) && Number.isFinite(live)){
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

    drawHud();
    store.lastUIms = now;
  }

  // --------- HISTORY / GRAPH / FFT ---------
  if ((now - (store.lastHistMs ?? 0)) >= (1000 / store.HIST_HZ)){
    if (!store.rows) store.rows = [];
    const row = { t:+(tVideo.toFixed(3)), ...(store.angEma || {}) };
    store.rows.push(row);

    if (store.isCamera){
      while (store.rows.length && (row.t - store.rows[0].t > store.WINDOW_S)) store.rows.shift();
    } else if (store.rows.length > store.MAX_ROWS) {
      store.rows.shift();
    }

    graphPlotColumn(row);
    renderGraph();

    updateFFT(now);
    trySnapshots();

    store.lastHistMs = now;
  }

  store.rafId = requestAnimationFrame(detectPoseLoop);
}

// --- Helpers ---

function drawColoredSkeletonOnVideo(pose, severity){
  const { canvas, ctx, video } = store.els;
  if (!ctx || !canvas || !video) return;

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  if (pose){
    const thr = store.SCORE_THR || 0.3;
    const map={}; pose.keypoints.forEach(k => map[k.name]=k);

    const groups = [
      { key:'KL', seg:[['right_hip','right_knee'],['right_knee','right_ankle']] },
      { key:'KR', seg:[['left_hip','left_knee'],['left_knee','left_ankle']] },
      { key:'EL', seg:[['left_shoulder','left_elbow'],['left_elbow','left_wrist']] },
      { key:'ER', seg:[['right_shoulder','right_elbow'],['right_elbow','right_wrist']] },
      { key:'HL', seg:[['left_shoulder','left_hip']] },
      { key:'HR', seg:[['right_shoulder','right_hip']] },
      { key:'AL', seg:[['left_elbow','left_shoulder']] },
      { key:'AR', seg:[['right_elbow','right_shoulder']] },
      { key:'TL', seg:[['left_shoulder','left_hip']] },
      { key:'TR', seg:[['right_shoulder','right_hip']] },
    ];

    const pick = (tag)=> tag==='good' ? '#4dff88' : (tag==='warn' ? '#ffd166' : '#ff6b6b');

    ctx.lineWidth = 4;
    for (const g of groups){
      const tag = severity[g.key] || 'warn';
      ctx.strokeStyle = pick(tag);
      for (const [a,b] of g.seg){
        const A=map[a], B=map[b];
        if (!A||!B||A.score<thr||B.score<thr) continue;
        ctx.beginPath(); ctx.moveTo(A.x,A.y); ctx.lineTo(B.x,B.y); ctx.stroke();
      }
    }

    ctx.fillStyle = '#ffffff';
    for (const k of pose.keypoints){
      if (k.score < thr) continue;
      ctx.beginPath(); ctx.arc(k.x,k.y,3,0,2*Math.PI); ctx.fill();
    }
  }

  ctx.restore();
}

function updatePhase(tVideo, refAngle){
  const m = store.match; if (!m) return 0;
  const T = store.template?.T_avg || m.T || 1.0;

  const CROSS = 90, HYST = 3;
  let s = m.state || 0;
  if (s === 0){
    if (refAngle >= CROSS+1) s = +1;
    else if (refAngle <= CROSS-1) s = -1;
  } else if (s === +1){
    if (refAngle <= CROSS - HYST) s = -1;
  } else if (s === -1){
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

function colorForError(degErr, target, std, tolBase=5){
  const tol = Math.max(tolBase, std || 0);
  const band5 = Math.max(tolBase, 0.05 * Math.max(10, target||10)); 
  const thrGood = Math.max(tol, band5);
  const aerr = Math.abs(degErr);
  if (aerr <= thrGood*0.5) return 'good'; 
  if (aerr <= thrGood*1.2) return 'warn'; 
  return 'bad';                            
}

function trySnapshots(){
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

  if (maxPose && store.els.snapMaxCtx){
    drawSkeletonStandalone(
      store.els.snapMaxCtx,
      store.els.snapMax.width,
      store.els.snapMax.height,
      maxPose.keypoints,
      { title: `t≈${kl[iMax].t.toFixed(2)} s` }
    );
  }
  if (minPose && store.els.snapMinCtx){
    drawSkeletonStandalone(
      store.els.snapMinCtx,
      store.els.snapMin.width,
      store.els.snapMin.height,
      minPose.keypoints,
      { title: `t≈${kl[iMin].t.toFixed(2)} s` }
    );
  }
}

function findRecentExtremum(arr, kind){
  for (let i = arr.length - 3; i >= 2; i--){
    const a = arr[i-1].v, b = arr[i].v, c = arr[i+1].v;
    const isMax = (b >= a && b >= c);
    const isMin = (b <= a && b <= c);
    if ((kind === 'max' && isMax) || (kind === 'min' && isMin)) return i;
  }
  return -1;
}

function nearestPose(buf, t){
  if (!buf.length) return null;
  let best = null, bestDt = 1e9;
  for (const f of buf){
    const dt = Math.abs(f.t - t);
    if (dt < bestDt){ best = f; bestDt = dt; }
  }
  return (bestDt <= 0.2) ? best : null;
}