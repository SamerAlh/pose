import { store } from './store.js';
import { GRAPH, BAR } from './constants.js';

function clamp01(x){ return Math.max(0,Math.min(1,x)); }
function angleColor(val){ if(isNaN(val)) return '#505050'; const t=clamp01(val/180), g=Math.round(255*t), r=Math.round(255*(1-t)); return `rgb(${r},${g},0)`; }

export function drawHud(){
  const { hudCanvas, hctx } = store.els;
  const pairs=[["Arm–Torso",store.angEma.AL,store.angEma.AR],["Elbow",store.angEma.EL,store.angEma.ER],["Hip",store.angEma.HL,store.angEma.HR],["Knee",store.angEma.KL,store.angEma.KR],["Torso",store.angEma.TL,store.angEma.TR]];
  hctx.fillStyle='#202020'; hctx.fillRect(0,0,hudCanvas.width,hudCanvas.height);
  hctx.fillStyle='#e6e6e6'; hctx.font='14px Arial,sans-serif'; hctx.textAlign='left'; hctx.fillText('Angles (0→red … 180→green)', BAR.pad, BAR.pad+10);
  const y0=BAR.pad+26; hctx.fillStyle='#a5d0ff'; hctx.fillText('L', BAR.pad+BAR.labelW, y0-6); hctx.fillText('R', BAR.pad+BAR.labelW+BAR.barW+BAR.gapLR, y0-6);
  const keyPairs=GRAPH.bands.map(row=>[row[1],row[2]]);
  for(let i=0;i<pairs.length;i++){
    const [name,L,R]=pairs[i]; const [kL,kR]=keyPairs[i]; const y=y0+i*68;
    hctx.fillStyle='#e0e0e0'; hctx.font='13px Arial,sans-serif'; hctx.fillText(name,BAR.pad,y+BAR.barH-2);
    function one(x,val,key,side){
      hctx.strokeStyle='#555'; hctx.strokeRect(x,y,BAR.barW,BAR.barH);
      if(Number.isFinite(val)){
        const w=Math.max(0,Math.round(clamp01(val/180)*(BAR.barW-2)));
        hctx.fillStyle=angleColor(val); hctx.fillRect(x+1,y+1,w,BAR.barH-2);
        hctx.fillStyle='#eee'; hctx.font='12px Arial,sans-serif'; hctx.fillText(`${val.toFixed(0)}°`, x+BAR.barW+6, y+BAR.barH-2);
      } else { hctx.fillStyle='#aaa'; hctx.font='12px Arial,sans-serif'; hctx.fillText('--', x+BAR.barW+6, y+BAR.barH-2); }
      const rpm=(store.paceRPM[key]??0).toFixed(1), tot=(store.totalCross[key]??0);
      hctx.fillStyle='#bbb'; hctx.font='11px Arial,sans-serif'; hctx.textAlign='center'; hctx.fillText(`${side}: ${rpm} rpm • Σ ${tot}`, x+BAR.barW/2, y+BAR.barH+12); hctx.textAlign='left';
    }
    one(BAR.pad+BAR.labelW, L, kL, 'L'); one(BAR.pad+BAR.labelW+BAR.barW+BAR.gapLR, R, kR, 'R');
  }
}
