import { store } from './store.js';
import { computeSpectrumForKey, getBestReference } from './spectrum.js';

export function learnTemplateFromRows({ rows=null, refKey=null, N=200, minReps=3 } = {}){
  const all = rows || store.rows || [];
  
  if (all.length < 40) return { ok:false, reason:'Not enough data' };

  // choose reference
  let ref = refKey;
  if (!ref){
    const best = getBestReference(all);
    if (!best || !best.key) return { ok:false, reason:'No reliable reference angle' };
    ref = best.key;
  }
  const keys = ['AL','AR','EL','ER','HL','HR','KL','KR','TL','TR'];

  function lastSeconds(rowsArr, sec){
    const tEnd = rowsArr[rowsArr.length-1].t;
    const tStart = Math.max(rowsArr[0].t, tEnd - sec);
    let i = rowsArr.length-1;
    while (i>0 && rowsArr[i-1].t >= tStart) i--;
    return rowsArr.slice(i);
  }

  function tryWindow(sec){
    const subset = lastSeconds(all, sec);
    if (subset.length < 25) return { ok:false, reason:'Too short window' };

    const t = subset.map(r=>r.t);
    const Y = Object.fromEntries(keys.map(k => [k, subset.map(r => r[k])]));
    const yRefRaw = Y[ref]?.slice() || [];
    if (!yRefRaw.length) return { ok:false, reason:'Missing reference series' };

    const yRef = smoothMA(yRefRaw, 5);
    let peaks = findPeaks(yRef, t, { minProm:6, minSep:0.25 });

    const spacings = [];
    for (let i=1;i<peaks.length;i++) spacings.push(peaks[i].t - peaks[i-1].t);
    const stable = isStable(spacings);

    if (!stable || peaks.length < (minReps + 1)){
      const S = computeSpectrumForKey(subset, ref);
      const Tfft = Number.isFinite(S?.period) ? S.period : NaN;
      if (Number.isFinite(Tfft) && Tfft >= 0.25 && Tfft <= 6.0){
        peaks = buildPeaksFromFFT(t, Tfft);
      }
    }

    if (peaks.length < Math.max(2, minReps+1)){
      return { ok:false, reason:'Too few/unstable reps' };
    }

    // phase normalize cycles
    const grid = Float32Array.from({length:N}, (_,i)=> i/(N-1));
    const buckets = Object.fromEntries(keys.map(k => [k, []]));
    const periods = [];

    for (let i=0;i<peaks.length-1;i++){
      const a = peaks[i].idx, b = peaks[i+1].idx;
      const t0 = t[a], t1 = t[b];
      const T  = t1 - t0;
      if (!Number.isFinite(T) || T < 0.25) continue;
      periods.push(T);

      const phase = t.slice(a, b+1).map(tt => (tt - t0) / T);
      for (const k of keys){
        const segY = Y[k].slice(a, b+1);
        buckets[k].push(resampleOnPhase(phase, segY, grid));
      }
    }

    if (periods.length < Math.max(minReps, 2)){
      return { ok:false, reason:'Too few clean cycles' };
    }

    const angleWaves = {};
    for (const k of keys){
      const arr = buckets[k];
      const M = new Float32Array(N), S = new Float32Array(N);
      for (let j=0;j<N;j++){
        let m=0,n=0; for (const v of arr){ const x=v[j]; if (Number.isFinite(x)){ m+=x; n++; } }
        m = n ? m/n : NaN; M[j]=m;
        let s2=0, nn=0; for (const v of arr){ const x=v[j]; if (Number.isFinite(x)){ s2+=(x-m)*(x-m); nn++; } }
        S[j] = (nn>1) ? Math.sqrt(s2/(nn-1)) : 0;
      }
      angleWaves[k] = { mean:M, std:S };
    }

    const T_avg = median(periods);
    const tolDeg = 5;

    store.template = { refKey:ref, N, T_avg, grid, angles:angleWaves, tolDeg };
    return { ok:true, reps: periods.length, refKey:ref, T_avg };
  }

  // 1) Try small window first (relevant if using rolling buffer)
  let res = tryWindow(3);
  if (!res.ok) res = tryWindow(10);
  
  // 2) If explicit rows passed (Learning mode), or window failed, try full fallback
  if (!res.ok || rows) {
    const S = computeSpectrumForKey(all, ref);
    const Tfft = Number.isFinite(S?.period) ? S.period : NaN;
    if (!Number.isFinite(Tfft)) return { ok:false, reason:'FFT fallback failed' };

    const t = all.map(r=>r.t);
    const Y = Object.fromEntries(keys.map(k => [k, all.map(r => r[k])]));
    const peaks = buildPeaksFromFFT(t, Tfft);
    
    if (peaks.length < Math.max(2, minReps+1)){
      return { ok:false, reason:'Too few cycles' };
    }

    const grid = Float32Array.from({length:N}, (_,i)=> i/(N-1));
    const buckets = Object.fromEntries(keys.map(k => [k, []]));
    const periods = [];

    for (let i=0;i<peaks.length-1;i++){
      const a = peaks[i].idx, b = peaks[i+1].idx;
      const t0 = t[a], t1 = t[b];
      const T  = t1 - t0;
      if (!Number.isFinite(T) || T < 0.25) continue;
      periods.push(T);

      const phase = t.slice(a, b+1).map(tt => (tt - t0) / T);
      for (const k of keys){
        const segY = Y[k].slice(a, b+1);
        buckets[k].push(resampleOnPhase(phase, segY, grid));
      }
    }
    if (!periods.length) return { ok:false, reason:'No usable cycles' };

    const angleWaves = {};
    for (const k of keys){
      const arr = buckets[k];
      const M = new Float32Array(N), S2 = new Float32Array(N);
      for (let j=0;j<N;j++){
        let m=0,n=0; for (const v of arr){ const x=v[j]; if (Number.isFinite(x)){ m+=x; n++; } }
        m = n ? m/n : NaN; M[j]=m;
        let s2=0, nn=0; for (const v of arr){ const x=v[j]; if (Number.isFinite(x)){ s2+=(x-m)*(x-m); nn++; } }
        S2[j] = (nn>1) ? Math.sqrt(s2/(nn-1)) : 0;
      }
      angleWaves[k] = { mean:M, std:S2 };
    }

    const T_avg = median(periods);
    const tolDeg = 5;
    store.template = { refKey:ref, N, T_avg, grid, angles:angleWaves, tolDeg };
    return { ok:true, reps: periods.length, refKey:ref, T_avg };
  }
  
  return res;
}

// --- helpers (unchanged) ---
function smoothMA(arr, win=5){
  if (win <= 1) return Float32Array.from(arr);
  const half = Math.floor(win/2);
  const out = new Float32Array(arr.length);
  for (let i=0;i<arr.length;i++){
    let s=0, n=0;
    for (let k=-half;k<=half;k++){
      const j = i+k;
      if (j>=0 && j<arr.length && Number.isFinite(arr[j])){ s+=arr[j]; n++; }
    }
    out[i] = n ? s/n : arr[i];
  }
  return out;
}

function findPeaks(y, t, {minProm=6, minSep=0.25} = {}){
  const out=[]; let lastT=-1e9;
  for (let i=1; i<y.length-1; i++){
    const a=y[i-1], b=y[i], c=y[i+1];
    if (!isFinite(a)||!isFinite(b)||!isFinite(c)) continue;
    if (b>=a && b>=c && (b - Math.min(a,c) >= minProm)){
      if ((t[i]-lastT) < minSep) continue;
      out.push({ idx:i, t:t[i], val:b }); lastT = t[i];
    }
  }
  return out;
}

function isStable(arr){
  if (!arr || arr.length < 3) return false;
  const m = arr.reduce((s,v)=>s+v,0)/arr.length;
  if (!Number.isFinite(m) || m <= 1e-6) return false;
  const s2 = arr.reduce((s,v)=> s+(v-m)*(v-m), 0) / arr.length;
  const cv = Math.sqrt(s2) / m; 
  return cv < 0.20;
}

function buildPeaksFromFFT(t, T){
  const out = [];
  if (!t.length || !Number.isFinite(T) || T<=0) return out;
  const t0 = t[0], tEnd = t[t.length-1];
  for (let tau = t0; tau <= tEnd + 1e-9; tau += T){
    const j = nearestIndex(t, tau);
    out.push({ idx:j, t:t[j], val:0 });
  }
  const uniq = [];
  let prev = -1;
  for (const p of out){
    if (p.idx !== prev){ uniq.push(p); prev = p.idx; }
  }
  return uniq.length >= 2 ? uniq : [];
}

function nearestIndex(t, x){
  let lo=0, hi=t.length-1;
  while (hi - lo > 1){
    const mid = (lo + hi) >> 1;
    if (t[mid] < x) lo = mid; else hi = mid;
  }
  return (Math.abs(t[lo]-x) <= Math.abs(t[hi]-x)) ? lo : hi;
}

function resampleOnPhase(phaseArr, yArr, grid){
  const out = new Float32Array(grid.length);
  let j=0;
  for (let i=0;i<grid.length;i++){
    const ph = grid[i];
    while (j < phaseArr.length-2 && phaseArr[j+1] < ph) j++;
    const p0 = phaseArr[j], p1 = phaseArr[j+1];
    const y0 = yArr[j],    y1 = yArr[j+1];
    const u  = (ph - p0) / Math.max(1e-6, (p1 - p0));
    out[i]   = (isFinite(y0) && isFinite(y1)) ? (y0*(1-u) + y1*u) : NaN;
  }
  return out;
}

export function sampleTemplate(angleKey, phase01){
  const tpl = store.template; if (!tpl) return { target:NaN, std:0 };
  const A = tpl.angles[angleKey]; if (!A) return { target:NaN, std:0 };
  const i = Math.max(0, Math.min(tpl.N - 1, Math.round((phase01||0) * (tpl.N - 1))));
  return { target: A.mean[i], std: A.std[i] };
}

function median(a){ const b=[...a].sort((x,y)=>x-y); return b[b.length>>1]; }