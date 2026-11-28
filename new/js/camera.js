import { store } from './store.js';
import { initGraphBG, renderGraph } from './graph.js';
import { trackFrames, stopFrameTracking } from './frameClock.js';

export async function listCameras(){
  const cams=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput');
  const sel = store.els.cameraSelect; sel.innerHTML='';
  cams.forEach((c,i)=>{ const opt=document.createElement('option'); opt.value=c.deviceId; opt.textContent=c.label||`Camera ${i+1}`; sel.appendChild(opt); });
  return cams;
}

export async function startCamera(deviceId=null){
  stopMedia(); store.isCamera=true;
  const constraints={audio:false, video: deviceId?{deviceId:{exact:deviceId},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:60}}:{facingMode:{ideal:'user'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:60}}};
  const stream=await navigator.mediaDevices.getUserMedia(constraints);
  const { video, canvas, cameraSelect, graphCanvas } = store.els;

  video.srcObject=stream; await video.play(); trackFrames(video);
  const cams=await listCameras();
  const activeId=(stream.getVideoTracks?.()[0].getSettings?.().deviceId)||deviceId||'';
  const match=cams.find(c=>c.deviceId===activeId); if(match) cameraSelect.value=activeId;

  canvas.width=video.videoWidth; canvas.height=video.videoHeight;

  store.CUR_BAND_H=46; graphCanvas.height=store.TOP_PAD + 5*store.CUR_BAND_H + store.BOT_PAD;
  initGraphBG(); renderGraph();

  store.rows=[];
  store.angEma=Object.fromEntries(store.KEYS.map(k=>[k,NaN]));
  store.angEma2D=Object.fromEntries(store.KEYS.map(k=>[k,NaN]));
  store.startTime=performance.now();
}

export async function startFile(file){
  stopMedia(); store.isCamera=false;
  const { video, canvas, graphCanvas } = store.els;
  video.src=URL.createObjectURL(file);
  video.onloadedmetadata=()=>{ canvas.width=video.videoWidth; canvas.height=video.videoHeight; };
  await video.play(); trackFrames(video);

  store.CUR_BAND_H=46; graphCanvas.height=store.TOP_PAD + 5*store.CUR_BAND_H + store.BOT_PAD;
  initGraphBG(); renderGraph();

  store.rows=[];
  store.angEma=Object.fromEntries(store.KEYS.map(k=>[k,NaN]));
  store.angEma2D=Object.fromEntries(store.KEYS.map(k=>[k,NaN]));
  store.startTime=performance.now();
  video.loop = true;                 // let it loop automatically
  video.onended = async () => {
    try {
      video.currentTime = 0;
      await video.play();
    } catch {}
    // Do NOT call stopAll(); we want detection to keep running
  };
}

export function stopMedia(){
  const { video } = store.els;
  stopFrameTracking();
  if(video.srcObject){ try{ video.srcObject.getTracks().forEach(t=>t.stop()); }catch{} video.srcObject=null; }
  video.pause(); video.removeAttribute('src'); video.load?.();
}
