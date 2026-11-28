import { store } from './store.js';

const skeletonConnections = [
  ['nose', 'left_eye'], ['nose', 'right_eye'], ['left_eye', 'left_ear'], ['right_eye', 'right_ear'],
  ['left_shoulder', 'right_shoulder'], ['left_shoulder', 'left_elbow'], ['left_elbow', 'left_wrist'],
  ['right_shoulder', 'right_elbow'], ['right_elbow', 'right_wrist'],
  ['left_hip', 'right_hip'], ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'],
  ['left_hip', 'left_knee'], ['left_knee', 'left_ankle'], ['right_hip', 'right_knee'], ['right_knee', 'right_ankle']
];

export function drawSkeleton(pose) {
  const { video, canvas, ctx } = store.els;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  if (!pose) return;
  ctx.save(); ctx.globalAlpha = .95; ctx.shadowColor = 'rgba(110,231,243,.6)'; ctx.shadowBlur = 12;
  ctx.fillStyle = 'rgba(255,100,120,.95)';
  pose.keypoints.forEach(k => { if (k.score > store.SCORE_THR) { ctx.beginPath(); ctx.arc(k.x, k.y, 4.5, 0, 2 * Math.PI); ctx.fill(); } });
  ctx.strokeStyle = '#6ee7f3'; ctx.lineWidth = 3; const map = {}; pose.keypoints.forEach(k => map[k.name] = k);
  for (const [a, b] of skeletonConnections) { const ka = map[a], kb = map[b]; if (ka && kb && ka.score > store.SCORE_THR && kb.score > store.SCORE_THR) { ctx.beginPath(); ctx.moveTo(ka.x, ka.y); ctx.lineTo(kb.x, kb.y); ctx.stroke(); } }
  ctx.restore();
}
export function drawAnglesOverlay(pose) {
  if (!pose) return;
  const { ctx } = store.els;

  // map keypoints by name for positioning
  const map = {};
  pose.keypoints.forEach(k => map[k.name] = k);

  function angleAlpha(key){
    const s = store.planeScores?.[key];
    if (!Number.isFinite(s)) return 1;
    return 0.2 + 0.8 * s;
  }

  // helper to draw a label with an outline (readable on any background)
  function label(x, y, text, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '12px Arial, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  // where to place each angle label (choose a meaningful joint)
  const placements = {
    EL: map['left_elbow'],
    ER: map['right_elbow'],
    KL: map['left_knee'],
    KR: map['right_knee'],
    HL: map['left_hip'],
    HR: map['right_hip'],
    // shoulder elevation near the shoulders
    AL: map['left_shoulder'],
    AR: map['right_shoulder'],
    // Torso angles: mid between hip & shoulder on each side (if both exist)
    TL: (map['left_shoulder'] && map['left_hip'])
      ? { x: (map['left_shoulder'].x + map['left_hip'].x) / 2, y: (map['left_shoulder'].y + map['left_hip'].y) / 2, score: 1 }
      : null,
    TR: (map['right_shoulder'] && map['right_hip'])
      ? { x: (map['right_shoulder'].x + map['right_hip'].x) / 2, y: (map['right_shoulder'].y + map['right_hip'].y) / 2, score: 1 }
      : null,
  };

  // render labels for finite angles only, at the chosen positions
  for (const key of store.KEYS) {
    const val = store.angEma[key];
    const p = placements[key];
    if (Number.isFinite(val) && p && p.score > store.SCORE_THR) {
      label(p.x, p.y - 12, `${key} ${val.toFixed(0)}°`, angleAlpha(key));
    }
  }
}
// ADD to js/skeleton.js
export function drawSkeletonStandalone(ctx, width, height, keypoints, opts = {}) {
  const segs = [
    ['left_shoulder', 'right_shoulder'],
    ['left_shoulder', 'left_elbow'], ['left_elbow', 'left_wrist'],
    ['right_shoulder', 'right_elbow'], ['right_elbow', 'right_wrist'],
    ['left_hip', 'right_hip'],
    ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'],
    ['left_hip', 'left_knee'], ['left_knee', 'left_ankle'],
    ['right_hip', 'right_knee'], ['right_knee', 'right_ankle'],
  ];
  const SCORE_THR = opts.scoreThr ?? 0.3;

  // bounds for auto-scale
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const k of keypoints) { if (!k) continue; minX = Math.min(minX, k.x); maxX = Math.max(maxX, k.x); minY = Math.min(minY, k.y); maxY = Math.max(maxY, k.y); }
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const pad = 20;
  const s = Math.min((width - 2 * pad) / bw, (height - 2 * pad) / bh);
  const ox = (width - s * bw) / 2 - s * minX;
  const oy = (height - s * bh) / 2 - s * minY;

  // draw
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, width, height);

  // bones
  ctx.strokeStyle = opts.color || '#66d9ff';
  ctx.lineWidth = 2.0;
  const M = {}; keypoints.forEach(k => { if (k) M[k.name] = k; });
  for (const [a, b] of segs) {
    const A = M[a], B = M[b]; if (!A || !B || A.score < SCORE_THR || B.score < SCORE_THR) continue;
    ctx.beginPath();
    ctx.moveTo(ox + s * A.x, oy + s * A.y);
    ctx.lineTo(ox + s * B.x, oy + s * B.y);
    ctx.stroke();
  }
  // joints
  ctx.fillStyle = opts.jointColor || '#ffd166';
  for (const k of keypoints) {
    if (!k || k.score < SCORE_THR) continue;
    ctx.beginPath();
    ctx.arc(ox + s * k.x, oy + s * k.y, 3, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();

  if (opts.title) {
    ctx.save();
    ctx.fillStyle = '#9fb3d1';
    ctx.font = '12px Arial'; ctx.textAlign = 'left';
    ctx.fillText(opts.title, 8, 16);
    ctx.restore();
  }
}



