import { store } from './store.js';

// ===== Config =====
const FREQ_MIN          = 0.2;     // Hz
const FREQ_MAX          = 5.0;     // Hz
const ACT_KEYS          = ['KL','KR','EL','ER','AL','AR','HL','HR'];
const ACT_STRICT_THR    = 0.25;    
const CONF_THR          = 0.25;    
const MIN_ACTIVE_RATIO  = 0.15;    

let lastDraw = 0;

// ===== Utils =====
function hann(N){
  const w = new Float32Array(N);
  for (let n=0; n<N; n++) w[n] = 0.5 * (1 - Math.cos(2*Math.PI*n/(N-1)));
  return w;
}
function nextPow2(n){ return 1 << (32 - Math.clz32(Math.max(1, n - 1))); }

function fftReal(x){
  const N0 = x.length;
  const N = nextPow2(N0);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  re.set(x);

  // bit-reverse
  for (let i=0, j=0; i<N; i++){
    if (i<j){
      let tr=re[j]; re[j]=re[i]; re[i]=tr;
      let ti=im[j]; im[j]=im[i]; im[i]=ti;
    }
    let m = N>>1;
    while (m>=1 && j>=m){ j -= m; m >>= 1; }
    j += m;
  }
  for (let s=1; s<=Math.log2(N); s++){
    const m = 1<<s, m2 = m>>1, theta = -2*Math.PI/m;
    for (let k=0; k<N; k+=m){
      for (let j=0; j<m2; j++){
        const wr = Math.cos(theta*j), wi = Math.sin(theta*j);
        const xr = re[k+j+m2], xi = im[k+j+m2];
        const tr = wr*xr - wi*xi;
        const ti = wr*xi + wi*xr;
        const ur = re[k+j], ui = im[k+j];
        re[k+j]     = ur + tr;
        im[k+j]     = ui + ti;
        re[k+j+m2]  = ur - tr;
        im[k+j+m2]  = ui - ti;
      }
    }
  }
  return { re, im };
}

function interpAt(rows, key, t){
  let lo=0, hi=rows.length-1;
  while (hi - lo > 1){
    const mid = (lo + hi) >> 1;
    if (rows[mid].t < t) lo = mid; else hi = mid;
  }
  const r0 = rows[lo], r1 = rows[Math.min(hi, rows.length-1)];
  const a0 = r0[key], a1 = r1[key];
  if (!Number.isFinite(a0) || !Number.isFinite(a1)) return NaN;
  const u = (t - r0.t) / Math.max(1e-9, (r1.t - r0.t));
  return a0*(1-u) + a1*u;
}

// UPDATED: Handles CSV data (missing conf) and arbitrary time ranges
function resampleForFFT(rows, key, hz=30){
  if (!rows || rows.length < 2) return { t:[], y:[], fs:hz, act:[], conf:[] };
  
  const tStart = rows[0].t;
  const tEnd   = rows[rows.length-1].t;
  const dt     = 1/hz;

  const tArr = [];
  for (let v=tStart; v<=tEnd + 1e-9; v+=dt) tArr.push(v);

  // Helper: Get confidence or default to 1.0 (for CSVs)
  function confAt(tt){
    let lo=0, hi=rows.length-1;
    while (hi - lo > 1){
      const mid = (lo + hi) >> 1;
      if (rows[mid].t < tt) lo = mid; else hi = mid;
    }
    // Check if 'conf' or 'score' exists in row, otherwise 1.0
    const r0 = rows[lo], r1 = rows[Math.min(hi, rows.length-1)];
    const c0 = (r0.conf !== undefined) ? r0.conf : (r0.score !== undefined ? r0.score : 1.0);
    const c1 = (r1.conf !== undefined) ? r1.conf : (r1.score !== undefined ? r1.score : 1.0);
    return 0.5*(c0 + c1);
  }

  // Build traces for activity
  const traces = {};
  for (const k of ACT_KEYS){
    const arr = new Float32Array(tArr.length);
    for (let i=0;i<tArr.length;i++) arr[i] = interpAt(rows, k, tArr[i]);
    // fill NaNs with mean
    let sm=0, n=0; for (const v of arr){ if (Number.isFinite(v)){ sm+=v; n++; } }
    const mean = n? sm/n : 0;
    for (let i=0;i<arr.length;i++) if (!Number.isFinite(arr[i])) arr[i]=mean;
    traces[k] = arr;
  }

  // Activity = avg |d(angle)/dt|
  const velAgg = new Float32Array(tArr.length);
  for (let i=0;i<tArr.length;i++){
    let acc=0, cnt=0;
    for (const k of ACT_KEYS){
      const v0 = traces[k][Math.max(0, i-1)];
      const v1 = traces[k][Math.min(traces[k].length-1, i+1)];
      const dv = (v1 - v0) / Math.max(1e-3, 2*dt);
      if (Number.isFinite(dv)){ acc += Math.abs(dv); cnt++; }
    }
    velAgg[i] = cnt ? acc/cnt : 0;
  }
  const vSorted = Array.from(velAgg).sort((a,b)=>a-b);
  const v95 = vSorted[Math.floor(0.95*(vSorted.length-1))] || 1;
  const act = new Float32Array(tArr.length);
  for (let i=0;i<act.length;i++) act[i] = Math.max(0, Math.min(1, velAgg[i] / (v95 || 1)));

  // Confidence per sample
  const conf = new Float32Array(tArr.length);
  for (let i=0;i<conf.length;i++) conf[i] = confAt(tArr[i]);

  // Target series
  const y = new Float32Array(tArr.length);
  for (let i=0;i<tArr.length;i++) y[i] = interpAt(rows, key, tArr[i]);
  
  // replace NaNs by mean
  let sum=0, cnt=0; for (const v of y){ if (Number.isFinite(v)){ sum+=v; cnt++; } }
  const mean = cnt ? sum/cnt : 0;
  for (let i=0;i<y.length;i++) if (!Number.isFinite(y[i])) y[i]=mean;

  return { t: tArr, y, fs:hz, act, conf };
}

function smoothGate(g, win=5){
  if (win <= 1) return g;
  const out = new Float32Array(g.length);
  const half = Math.floor(win/2);
  for (let i=0;i<g.length;i++){
    let s=0, n=0;
    for (let k=-half;k<=half;k++){
      const j=i+k;
      if (j>=0 && j<g.length){ s+=g[j]; n++; }
    }
    out[i] = n ? s/n : 0;
  }
  return out;
}

function computeSpectrumUngated(y, fs){
  // detrend
  let m=0; for (const v of y) m+=v; m/=y.length;
  const N = y.length, w = hann(N), x = new Float32Array(N);
  for (let i=0;i<N;i++) x[i] = (y[i]-m) * w[i];
  const { re, im } = fftReal(x);
  const half = (re.length/2)|0;
  const mag = new Float32Array(half), freqs = new Float32Array(half);
  for (let k=0;k<half;k++){
    mag[k] = Math.hypot(re[k], im[k]);
    freqs[k] = k*fs/re.length;
  }
  let bestF = NaN, bestMag = -1;
  for (let k=0;k<half;k++){
    const f = freqs[k];
    if (f < FREQ_MIN || f > FREQ_MAX) continue;
    const v = mag[k];
    if (v > bestMag){ bestMag = v; bestF = f; }
  }
  const period = Number.isFinite(bestF) && bestF>1e-6 ? (1/bestF) : NaN;
  return { freqs, mag, period };
}

// Public API
export function initFFT(){
  const c = store.els.fftCanvas = document.getElementById('fftCanvas');
  store.els.fctx = c?.getContext('2d') || null;
}

export function computeSpectrumForKey(rows, key){ return computeSpectrum(rows, key); }

// Core function
function computeSpectrum(rows, key){
  // Resample the specific rows passed (visible range)
  const { y, fs, act, conf } = resampleForFFT(rows, key, 30);
  
  // Need at least ~1.5 seconds of data for decent FFT at low freq
  if (y.length < 45) return null; 

  // Gate
  const g = new Float32Array(y.length);
  let active = 0;
  for (let i=0;i<g.length;i++){
    const ok = (act[i] >= ACT_STRICT_THR) && (conf[i] >= CONF_THR);
    g[i] = ok ? 1 : 0;
    if (ok) active++;
  }
  const activeRatio = active / Math.max(1, g.length);

  // If activity is low (or imported CSV has low calculated velocity), fallback to Ungated
  if (activeRatio < MIN_ACTIVE_RATIO){
    const U = computeSpectrumUngated(y, fs);
    return { ...U, activeRatio };
  }

  // Detrend active
  let m=0, n=0; for (let i=0;i<y.length;i++){ if (g[i]){ m+=y[i]; n++; } }
  m = n ? (m/n) : 0;

  const N = y.length;
  const wH = hann(N);
  const wG = smoothGate(g, 5);
  const win = new Float32Array(N);
  for (let i=0;i<N;i++) win[i] = wH[i] * wG[i];

  const x = new Float32Array(N);
  for (let i=0;i<N;i++) x[i] = (y[i]-m) * win[i];

  const { re, im } = fftReal(x);
  const half = (re.length/2)|0;
  const mag = new Float32Array(half), freqs = new Float32Array(half);
  for (let k=0;k<half;k++){
    mag[k] = Math.hypot(re[k], im[k]);
    freqs[k] = k*fs/re.length;
  }

  let bestF = NaN, bestMag = -1;
  for (let k=0;k<half;k++){
    const f = freqs[k];
    if (f < FREQ_MIN || f > FREQ_MAX) continue;
    const v = mag[k];
    if (v > bestMag){ bestMag = v; bestF = f; }
  }
  const period = Number.isFinite(bestF) && bestF>1e-6 ? (1/bestF) : NaN;
  return { freqs, mag, period, activeRatio };
}

export function updateFFT(nowMs){
  const c = store.els.fftCanvas, ctx = store.els.fctx;
  if (!c || !ctx) return;
  if (nowMs - lastDraw < 800) return;
  lastDraw = nowMs;

  // ... (Draw code omitted for brevity as it's for the live canvas, not the analysis one)
  // The analysis.js handles its own drawing.
}

export function getBestReference(rows){
  const KEYS = ['KL','KR','EL','ER','HL','HR','AL','AR','TL','TR'];
  let best = { key:null, snr:-Infinity, period:NaN };
  for (const k of KEYS){
    const S = computeSpectrum(rows, k);
    if (!S || !S.freqs?.length || !Number.isFinite(S.period)) continue;
    const mags = Array.from(S.mag).filter((_,i)=> S.freqs[i] > 0.1);
    if (!mags.length) continue;
    const med = mags.slice().sort((a,b)=>a-b)[(mags.length>>1)];
    const peak = Math.max(...mags);
    const snr = med>0 ? (peak/med) : 0;
    if (snr > best.snr){ best = { key:k, snr, period: S.period }; }
  }
  return best;
}

export function getConsensusPeriod(rows){
  // ... (same as before)
  if (!rows || rows.length < 8) return { period: NaN, perAngle:{}, agree:false };
  const KEYS = ['AL','AR','EL','ER','HL','HR','KL','KR','TL','TR'];
  const perAngle = {};
  const vals = [];

  for (const key of KEYS){
    const S = computeSpectrum(rows, key);
    const p = S?.period ?? NaN;
    perAngle[key] = p;
    if (Number.isFinite(p)) vals.push(p);
  }
  if (vals.length < 3) return { period: NaN, perAngle, agree:false };

  vals.sort((a,b)=>a-b);
  const median = vals[(vals.length>>1)];
  const relErrs = vals.map(v => Math.abs(v - median)/median).sort((a,b)=>a-b);
  const idx60 = Math.floor(0.6*relErrs.length);
  const agree = relErrs[idx60] <= 0.15;
  return { period: median, perAngle, agree };
}