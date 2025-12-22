import { store } from './store.js';

function angleDeg(A,B,C){ if(!A||!B||!C) return NaN; const bax=A.x-B.x,bay=A.y-B.y,bcx=C.x-B.x,bcy=C.y-B.y; const n1=Math.hypot(bax,bay),n2=Math.hypot(bcx,bcy); if(n1<1e-6||n2<1e-6) return NaN; let c=(bax*bcx+bay*bcy)/(n1*n2); c=Math.max(-1,Math.min(1,c)); return Math.acos(c)*180/Math.PI; }
function angleToVertical(A,B){ if(!A||!B) return NaN; const vx=B.x-A.x,vy=B.y-A.y,n=Math.hypot(vx,vy); if(n<1e-6) return NaN; let c=vy/n; c=Math.max(-1,Math.min(1,c)); return Math.acos(c)*180/Math.PI; }
function kpMap(pose){ const m={}; pose.keypoints.forEach(k=>m[k.name]=k); return m; }
function ok3(m,a,b,c){ return m[a]?.score>store.SCORE_THR && m[b]?.score>store.SCORE_THR && m[c]?.score>store.SCORE_THR; }
function ok2(m,a,b){ return m[a]?.score>store.SCORE_THR && m[b]?.score>store.SCORE_THR; }

export function computeAngles(pose){
  const m=kpMap(pose);
  return {
    EL: ok3(m,'left_shoulder','left_elbow','left_wrist')?angleDeg(m['left_shoulder'],m['left_elbow'],m['left_wrist']):NaN,
    ER: ok3(m,'right_shoulder','right_elbow','right_wrist')?angleDeg(m['right_shoulder'],m['right_elbow'],m['right_wrist']):NaN,
    AL: ok3(m,'left_elbow','left_shoulder','left_hip')?angleDeg(m['left_elbow'],m['left_shoulder'],m['left_hip']):NaN,
    AR: ok3(m,'right_elbow','right_shoulder','right_hip')?angleDeg(m['right_elbow'],m['right_shoulder'],m['right_hip']):NaN,
    HL: ok3(m,'left_shoulder','left_hip','left_knee')?angleDeg(m['left_shoulder'],m['left_hip'],m['left_knee']):NaN,
    HR: ok3(m,'right_shoulder','right_hip','right_knee')?angleDeg(m['right_shoulder'],m['right_hip'],m['right_knee']):NaN,
    KL: ok3(m,'left_hip','left_knee','left_ankle')?angleDeg(m['left_hip'],m['left_knee'],m['left_ankle']):NaN,
    KR: ok3(m,'right_hip','right_knee','right_ankle')?angleDeg(m['right_hip'],m['right_knee'],m['right_ankle']):NaN,
    TL: ok2(m,'left_shoulder','left_hip')?angleToVertical(m['left_shoulder'],m['left_hip']):NaN,
    TR: ok2(m,'right_shoulder','right_hip')?angleToVertical(m['right_shoulder'],m['right_hip']):NaN,
  };
}
