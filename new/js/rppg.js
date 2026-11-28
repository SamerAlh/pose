// js/rppg.js
import { store } from './store.js';

const FS_HZ = 30;
const SAMPLE_HZ = 15;
const WIN_S = 12;
const MIN_S = 6;
const FREQ_MIN = 0.7;
const FREQ_MAX = 3.0;
const SAMPLE_W = 36;
const SAMPLE_H = 24;

const rCanvas = document.createElement('canvas');
const rCtx = rCanvas.getContext('2d', { willReadFrequently: true });

function clamp(x, a, b){ return Math.max(a, Math.min(b, x)); }

function kpMap2D(pose){
  const m = {};
  (pose?.keypoints || []).forEach(k => { m[k.name] = k; });
  return m;
}

function roiFromPose(m){
  const thr = store.SCORE_THR ?? 0.3;
  const le = m.left_eye, re = m.right_eye, n = m.nose;
  if (!le || !re || !n) return null;
  if ((le.score ?? 0) < thr || (re.score ?? 0) < thr || (n.score ?? 0) < thr) return null;

  const eyeMid = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const vx = eyeMid.x - n.x;
  const vy = eyeMid.y - n.y;
  const eyeDist = Math.hypot(le.x - re.x, le.y - re.y);
  if (!Number.isFinite(eyeDist) || eyeDist < 6) return null;

  const foreheadCenter = { x: eyeMid.x + 0.6 * vx, y: eyeMid.y + 0.6 * vy };
  const w = 1.4 * eyeDist;
  const h = 0.9 * eyeDist;

  return { x: foreheadCenter.x - w / 2, y: foreheadCenter.y - h / 2, w, h, conf: (le.score + re.score + n.score) / 3, eyeMid };
}

function sampleROI(video, roi){
  rCanvas.width = SAMPLE_W;
  rCanvas.height = SAMPLE_H;
  rCtx.drawImage(video, roi.x, roi.y, roi.w, roi.h, 0, 0, SAMPLE_W, SAMPLE_H);
  const data = rCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  let r = 0, g = 0, b = 0;
  const n = data.length / 4;
  for (let i = 0; i < data.length; i += 4){
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
  }
  r = (r / n) / 255;
  g = (g / n) / 255;
  b = (b / n) / 255;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return { r, g, b, luma };
}

function interpAt(rows, key, t){
  let lo = 0, hi = rows.length - 1;
  while (hi - lo > 1){
    const mid = (lo + hi) >> 1;
    if (rows[mid].t < t) lo = mid; else hi = mid;
  }
  const r0 = rows[lo], r1 = rows[Math.min(hi, rows.length - 1)];
  const v0 = r0[key], v1 = r1[key];
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return NaN;
  const u = (t - r0.t) / Math.max(1e-9, (r1.t - r0.t));
  return v0 * (1 - u) + v1 * u;
}

function hann(N){
  const w = new Float32Array(N);
  for (let n = 0; n < N; n++) w[n] = 0.5 * (1 - Math.cos(2 * Math.PI * n / (N - 1)));
  return w;
}
function nextPow2(n){ return 1 << (32 - Math.clz32(Math.max(1, n - 1))); }
function fftReal(x){
  const N0 = x.length;
  const N = nextPow2(N0);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  re.set(x);

  for (let i = 0, j = 0; i < N; i++){
    if (i < j){
      let tr = re[j]; re[j] = re[i]; re[i] = tr;
      let ti = im[j]; im[j] = im[i]; im[i] = ti;
    }
    let m = N >> 1;
    while (m >= 1 && j >= m){ j -= m; m >>= 1; }
    j += m;
  }
  for (let s = 1; s <= Math.log2(N); s++){
    const m = 1 << s, m2 = m >> 1, theta = -2 * Math.PI / m;
    for (let k = 0; k < N; k += m){
      for (let j = 0; j < m2; j++){
        const wr = Math.cos(theta * j), wi = Math.sin(theta * j);
        const xr = re[k + j + m2], xi = im[k + j + m2];
        const tr = wr * xr - wi * xi;
        const ti = wr * xi + wi * xr;
        const ur = re[k + j], ui = im[k + j];
        re[k + j] = ur + tr;
        im[k + j] = ui + ti;
        re[k + j + m2] = ur - tr;
        im[k + j + m2] = ui - ti;
      }
    }
  }
  return { re, im };
}

function computeBPM(samples){
  if (samples.length < 5) return { bpm: NaN, quality: 0 };
  const tStart = samples[0].t;
  const tEnd = samples[samples.length - 1].t;
  if ((tEnd - tStart) < MIN_S) return { bpm: NaN, quality: 0 };

  const dt = 1 / FS_HZ;
  const tArr = [];
  for (let t = tStart; t <= tEnd + 1e-9; t += dt) tArr.push(t);

  const r = new Float32Array(tArr.length);
  const g = new Float32Array(tArr.length);
  const b = new Float32Array(tArr.length);
  for (let i = 0; i < tArr.length; i++){
    r[i] = interpAt(samples, 'r', tArr[i]);
    g[i] = interpAt(samples, 'g', tArr[i]);
    b[i] = interpAt(samples, 'b', tArr[i]);
  }

  function fillMean(arr){
    let sm = 0, n = 0;
    for (const v of arr){ if (Number.isFinite(v)){ sm += v; n++; } }
    const mean = n ? sm / n : 0;
    for (let i = 0; i < arr.length; i++){
      if (!Number.isFinite(arr[i])) arr[i] = mean;
    }
    return mean;
  }
  const mr = fillMean(r), mg = fillMean(g), mb = fillMean(b);

  const X = new Float32Array(tArr.length);
  const Y = new Float32Array(tArr.length);
  for (let i = 0; i < tArr.length; i++){
    const Rn = (r[i] / Math.max(1e-6, mr)) - 1;
    const Gn = (g[i] / Math.max(1e-6, mg)) - 1;
    const Bn = (b[i] / Math.max(1e-6, mb)) - 1;
    X[i] = 3 * Rn - 2 * Gn;
    Y[i] = 1.5 * Rn + Gn - 1.5 * Bn;
  }
  let sx = 0, sy = 0;
  for (let i = 0; i < X.length; i++){ sx += X[i] * X[i]; sy += Y[i] * Y[i]; }
  const alpha = Math.sqrt(sx / Math.max(1e-9, sy));

  const S = new Float32Array(tArr.length);
  for (let i = 0; i < S.length; i++) S[i] = X[i] - alpha * Y[i];

  const w = hann(S.length);
  for (let i = 0; i < S.length; i++) S[i] *= w[i];

  const { re, im } = fftReal(S);
  const half = (re.length / 2) | 0;
  let bestF = NaN, bestMag = -1;
  const mags = [];

  for (let k = 1; k < half; k++){
    const f = k * FS_HZ / re.length;
    if (f < FREQ_MIN || f > FREQ_MAX) continue;
    const mag = Math.hypot(re[k], im[k]);
    mags.push(mag);
    if (mag > bestMag){ bestMag = mag; bestF = f; }
  }

  if (!Number.isFinite(bestF)) return { bpm: NaN, quality: 0 };
  const bpm = bestF * 60;
  const med = mags.length ? mags.slice().sort((a,b)=>a-b)[(mags.length>>1)] : 0;
  const snr = med > 1e-6 ? (bestMag / med) : 0;
  const quality = clamp((snr - 1) / 3, 0, 1);
  return { bpm, quality };
}

export function updateRPPG(pose, video, tNow, nowMs){
  if (!store.rppg?.enabled) return;
  if (!pose || !video) return;
  if (nowMs != null) {
    const minDt = 1000 / SAMPLE_HZ;
    if ((nowMs - (store.rppg.lastSampleMs || 0)) < minDt) return;
    store.rppg.lastSampleMs = nowMs;
  }

  const m = kpMap2D(pose);
  const roi = roiFromPose(m);
  if (!roi) return;

  const x0 = clamp(roi.x, 0, video.videoWidth - 1);
  const y0 = clamp(roi.y, 0, video.videoHeight - 1);
  const w = clamp(roi.w, 2, video.videoWidth - x0);
  const h = clamp(roi.h, 2, video.videoHeight - y0);

  const sample = sampleROI(video, { x: x0, y: y0, w, h });
  if (!sample) return;
  const buf = store.rppg.buffer;
  buf.push({ t: tNow, r: sample.r, g: sample.g, b: sample.b });
  const tMin = tNow - WIN_S;
  while (buf.length && buf[0].t < tMin) buf.shift();

  const res = computeBPM(buf);
  const conf = Number.isFinite(roi.conf) ? roi.conf : 0.5;
  const luma = sample.luma;
  const brightOk = (luma > 0.15 && luma < 0.85) ? 1 : 0.5;

  let motionPenalty = 1;
  if (roi.eyeMid && store.rppg.prevEyeMid) {
    const dx = roi.eyeMid.x - store.rppg.prevEyeMid.x;
    const dy = roi.eyeMid.y - store.rppg.prevEyeMid.y;
    const d = Math.hypot(dx, dy);
    motionPenalty = clamp(1 - (d / 30), 0.3, 1);
  }
  store.rppg.prevEyeMid = roi.eyeMid || store.rppg.prevEyeMid;

  store.rppg.bpm = res.bpm;
  store.rppg.quality = clamp(res.quality * conf * brightOk * motionPenalty, 0, 1);
  store.rppg.roi = { x: x0, y: y0, w, h };
  store.rppg.lastLuma = luma;
}
