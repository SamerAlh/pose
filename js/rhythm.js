import { store } from './store.js';
import { CROSS_DEG, HYST_DEG, PACE_WIN_S } from './constants.js';

export function resetRhythm(){
  store.state = {}; store.crossingTimes = {}; store.totalCross = {}; store.paceRPM = {};
  for(const k of store.KEYS){ store.state[k]=0; store.crossingTimes[k]=[]; store.totalCross[k]=0; store.paceRPM[k]=0; }
}

export function updateRhythm(t,values){
  for(const k of store.KEYS){
    const v=values[k]; if(!Number.isFinite(v)) continue;
    let s=store.state[k]||0;
    if(s===0){ if(v>=CROSS_DEG+1) s=+1; else if(v<=CROSS_DEG-1) s=-1; store.state[k]=s; }
    else if(s===+1){ if(v<=CROSS_DEG-HYST_DEG){ store.crossingTimes[k].push(t); store.totalCross[k]+=1; store.state[k]=-1; } }
    else if(s===-1){ if(v>=CROSS_DEG+HYST_DEG){ store.crossingTimes[k].push(t); store.totalCross[k]+=1; store.state[k]=+1; } }
    const arr=store.crossingTimes[k]; const tMin=t-PACE_WIN_S; while(arr.length && arr[0]<tMin) arr.shift();
    store.paceRPM[k]=(arr.length/2)*(60/PACE_WIN_S);
  }
}
