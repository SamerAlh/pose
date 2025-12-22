import { store } from './store.js';
import { GRAPH } from './constants.js';

export function initGraphBG(){
  const { graphCanvas, gctx } = store.els;
  store.gbg = document.createElement('canvas'); store.gbx = store.gbg.getContext('2d');
  store.gimg = document.createElement('canvas'); store.gix = store.gimg.getContext('2d');

  store.gbg.width = graphCanvas.width; store.gbg.height = graphCanvas.height;
  const gbx = store.gbx;
  gbx.fillStyle='#111'; gbx.fillRect(0,0,store.gbg.width,store.gbg.height);

  GRAPH.bands.forEach((row,bi)=>{
    const ybase=store.TOP_PAD+bi*store.CUR_BAND_H+(store.CUR_BAND_H>>1)+8;
    gbx.strokeStyle='#222'; gbx.beginPath(); gbx.moveTo(0,ybase); gbx.lineTo(store.gbg.width,ybase); gbx.stroke();
    const y90=ybase-Math.round((90/180)*(store.CUR_BAND_H-16));
    gbx.strokeStyle='#1a1a1a'; gbx.beginPath(); gbx.moveTo(0,y90); gbx.lineTo(store.gbg.width,y90); gbx.stroke();
    gbx.fillStyle='#c8c8c8'; gbx.font='13px Arial,sans-serif'; gbx.fillText(row[0],10,ybase-(store.CUR_BAND_H>>1)+10);
    [0,90,180].forEach(deg=>{ const yy=ybase-Math.round((deg/180)*(store.CUR_BAND_H-16)); gbx.fillStyle='#888'; gbx.fillText(String(deg), store.gbg.width-32, yy+4); });
  });

  store.gimg.width=store.gbg.width; store.gimg.height=store.gbg.height; store.gix.clearRect(0,0,store.gimg.width,store.gimg.height);
  store.graphX=0;
}

export function renderGraph(){
  const { graphCanvas, gctx } = store.els;
  const w=graphCanvas.width,h=graphCanvas.height,gx=store.graphX;
  gctx.clearRect(0,0,w,h);
  if(gx>0){
    gctx.drawImage(store.gbg,gx,0,w-gx,h,0,0,w-gx,h);
    gctx.drawImage(store.gbg,0,0,gx,h,w-gx,0,gx,h);
    gctx.drawImage(store.gimg,gx,0,w-gx,h,0,0,w-gx,h);
    gctx.drawImage(store.gimg,0,0,gx,h,w-gx,0,gx,h);
  } else { gctx.drawImage(store.gbg,0,0); gctx.drawImage(store.gimg,0,0); }
  gctx.save(); gctx.font='16px Arial,sans-serif'; gctx.fillStyle='#e6e6e6'; gctx.textAlign='center'; gctx.textBaseline='top';
  gctx.fillText('Rolling angles (0–180°, last 20 s)', w/2, 4); gctx.restore();
}

import { LINE_COLS } from './constants.js';
export function graphPlotColumn(values){
  const w=store.gimg.width,h=store.gimg.height; const gix=store.gix;
  gix.clearRect(store.graphX,0,store.X_STEP,h);

  GRAPH.bands.forEach((row,bi)=>{
    const ybase=store.TOP_PAD+bi*store.CUR_BAND_H+(store.CUR_BAND_H>>1)+8;
    [['L',-1],['R',+1]].forEach(([side,shift])=>{
      const key=row[1+(side==='L'?0:1)], v=values[key];
      if(Number.isFinite(v)){
        const frac=Math.max(0,Math.min(1,v/180));
        const y=ybase-Math.round(frac*(store.CUR_BAND_H-16))+shift;
        gix.fillStyle=LINE_COLS[key]||'#ddd'; gix.fillRect(store.graphX,y-1,store.X_STEP,2);
      }
    });
  });
  store.graphX=(store.graphX+store.X_STEP)%w;
}
