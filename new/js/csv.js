import { store } from './store.js';
import { toast } from './toast.js';
import { angleConfidence } from './angles.js';

const ANGLE_KEYS=["AL","AR","EL","ER","HL","HR","KL","KR","TL","TR"];
// per-frame measurement quality (quality.js): body turn from facing the camera (°), share of the body inside the
// frame, body extent as a share of the frame; and the view correction used (calibration.js: image x was divided by
// view_c, 1 = none or the depth correction, which redraws the limbs from their foreshortening instead)
const QUALITY_KEYS=["yaw","in_frame","size","view_c"];
// the keypoints behind the angles, in image pixels with their scores, so a recording can be measured again
export const KEYPOINTS=["nose","left_shoulder","right_shoulder","left_elbow","right_elbow","left_wrist","right_wrist",
  "left_hip","right_hip","left_knee","right_knee","left_ankle","right_ankle"];
const KEYPOINT_COLS=KEYPOINTS.flatMap(k=>[`${k}_x`,`${k}_y`,`${k}_score`]);

// One recorded row: frame time (s), angles, each angle's confidence (lowest keypoint score) as KEY_conf, the frame's
// quality and view correction, and the keypoints (all missing when no person was found)
export function makeRow(t, angles, pose, quality = null, view = null){
  const conf = pose ? angleConfidence(pose) : {};
  const row = { t: +t.toFixed(4) };
  for(const k of ANGLE_KEYS){
    row[k] = Number.isFinite(angles?.[k]) ? angles[k] : NaN;
    row[`${k}_conf`] = Number.isFinite(conf[k]) ? +conf[k].toFixed(3) : 0;
  }
  const q = (v, d) => (Number.isFinite(v) ? +v.toFixed(d) : NaN);
  row.yaw = q(quality?.yaw, 1);
  row.in_frame = q(quality?.inFrame, 2);
  row.size = q(quality?.size, 3);
  row.view_c = pose ? q(view?.c ?? 1, 4) : NaN;
  const kp = {};
  for(const k of pose?.keypoints || []) kp[k.name] = k;
  for(const k of KEYPOINTS){
    row[`${k}_x`] = q(kp[k]?.x, 1);
    row[`${k}_y`] = q(kp[k]?.y, 1);
    row[`${k}_score`] = q(kp[k]?.score, 3);
  }
  return row;
}

/** The pose stored in a row, or null when the row has no keypoints. */
export function poseFromRow(r){
  const keypoints = KEYPOINTS.filter(k => Number.isFinite(r[`${k}_x`]) && Number.isFinite(r[`${k}_y`]))
    .map(k => ({ name: k, x: r[`${k}_x`], y: r[`${k}_y`], score: Number.isFinite(r[`${k}_score`]) ? r[`${k}_score`] : 0 }));
  return keypoints.length ? { keypoints } : null;
}

// Convert array of objects to CSV Blob (confidence, quality and keypoint columns only when the rows have them).
// `meta` (angle convention, model, plane, calibration, source…) goes on a first comment line as JSON, so a file
// says how its numbers were made.
export function makeCsvBlob(rows, meta = null){
  if(!rows || rows.length===0){ return null; }
  const withConf = rows.some(r => 'AL_conf' in r);
  const withQuality = rows.some(r => 'yaw' in r);
  const withKeypoints = rows.some(r => 'left_shoulder_x' in r);
  const cols=["t",...ANGLE_KEYS,...(withConf ? ANGLE_KEYS.map(k=>`${k}_conf`) : []),
    ...(withQuality ? QUALITY_KEYS.filter(k => rows.some(r => k in r)) : []),...(withKeypoints ? KEYPOINT_COLS : [])];
  let csv=(meta ? `# ${JSON.stringify(meta)}\n` : "")+cols.join(",")+"\n";
  for(const r of rows){
    csv+=cols.map(k=>{ const v=r[k]; return (typeof v==='number' && !Number.isFinite(v))? "" : v; }).join(",")+"\n";
  }
  return new Blob([csv],{type:"text/csv"});
}

// Generic download function
export function downloadCSVData(dataArray, meta = null) {
  if (!dataArray || dataArray.length === 0) {
    toast('No data to save','error');
    return;
  }

  const blob = makeCsvBlob(dataArray, meta);
  if(!blob) return;
  
  const ts=new Date().toISOString().replace(/[-:]/g,"").slice(0,15).replace('T','_');
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a'); 
  a.href=url; 
  a.download=`pose_${store.isCamera?'cam':'file'}_${ts}.csv`; 
  a.click(); 
  URL.revokeObjectURL(url);
  toast('CSV downloaded');
}