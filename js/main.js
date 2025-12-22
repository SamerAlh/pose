import { store } from './store.js';
import { toast } from './toast.js';

import {
  initSupabase,
  updateAuthUI,
  signOut,
  loadMyFiles,
  handleFilesAction,
} from './auth.js';

import { listCameras, startCamera, startFile, stopMedia } from './camera.js';
import { initBlazePoseMediaPipe, detectPoseLoop } from './pose.js';
import { initGraphBG, renderGraph } from './graph.js';
import { initFFT } from './spectrum.js';
import { downloadCSVData } from './csv.js';
import { learnTemplateFromRows } from './template.js';
import { initAnalysis, loadCsvFile } from './analysis.js';

// ---------------------- bind DOM ----------------------
function bindEls(){
  const byId = (id)=>document.getElementById(id);

  Object.assign(store.els, {
    // Media
    video: byId('video'), refVideo: byId('refVideo'),
    canvas: byId('canvas'), ctx: byId('canvas')?.getContext('2d'),
    hudCanvas: byId('hudCanvas'), hctx: byId('hudCanvas')?.getContext('2d'),
    graphCanvas: byId('graphCanvas'), gctx: byId('graphCanvas')?.getContext('2d'),
    fftCanvas: byId('fftCanvas'), fctx: byId('fftCanvas')?.getContext('2d'),

    // Snapshots
    snapMax: byId('snapMax'), snapMin: byId('snapMin'),
    snapMaxCtx: byId('snapMax')?.getContext('2d'), snapMinCtx: byId('snapMin')?.getContext('2d'),

    // Controls
    startCameraBtn: byId('startCameraBtn'),
    stopBtn: byId('stopBtn'),
    videoFileInput: byId('videoFile'),
    
    // Toggles
    recordBtn: byId('recordBtn'),
    learnBtn: byId('learnBtn'),
    
    toggleFilesBtn: byId('toggleFilesBtn'),
    filesPanel: byId('filesPanel'), filesTable: byId('filesTable'),

    signOutBtn: byId('signOutBtn'), userBadge: byId('userBadge'), avatar: byId('avatar'),
    liveMatchBtn: byId('liveMatchBtn'),
    cameraSelect: byId('cameraSelect'), statusMsg: byId('statusMsg'),
    toggleAnglesBtn: byId('toggleAnglesBtn'),

    // Analysis
    csvImportInput: byId('csvImport'),
    analysisOverlay: byId('analysisOverlay'),
    analysisChart: byId('analysisChart'),
    analysisStats: byId('analysisStats'),
    analysisRhythm: byId('analysisRhythm'),
    closeAnalysisBtn: byId('closeAnalysisBtn'),
  });

  // Click canvas to pause/play uploaded video
  if (store.els.canvas && store.els.video){
    store.els.canvas.addEventListener('click', async ()=>{
      const v = store.els.video;
      try { if (!store.isCamera) { if (v.paused) await v.play(); else v.pause(); } } catch {}
    });
  }

  if (store.els.video){
    store.els.video.loop = true;
    store.els.video.onended = async () => {
      try { store.els.video.currentTime = 0; await store.els.video.play(); } catch {}
    };
  }

  // Toggle angles overlay
  const anglesBtn = store.els.toggleAnglesBtn;
  if (anglesBtn){
    anglesBtn.addEventListener('click', ()=>{
      store.showAngles = !store.showAngles;
      anglesBtn.setAttribute('aria-pressed', store.showAngles ? 'true' : 'false');
      anglesBtn.textContent = store.showAngles ? '👁️ Hide Angles' : '👁️ Show Angles';
    });
  }
}

// ---------------------- flows ----------------------
async function startCameraFlow(){
  try{
    // 1. Force WebGL for GPU
    await tf.ready(); 
    try{ 
      await tf.setBackend('webgl'); 
      console.log('TF.js Backend:', tf.getBackend());
    }catch(e){ 
      console.warn('WebGL unavailable, using cpu/wasm'); 
    }
    
    await initBlazePoseMediaPipe();

    store.isCamera = true;
    await startCamera(store.els.cameraSelect?.value || null);

    if(!store.isRunning){
      store.isRunning = true;
      requestAnimationFrame(detectPoseLoop);
    }

    if (store.els.startCameraBtn) store.els.startCameraBtn.disabled = true;
    if (store.els.videoFileInput) store.els.videoFileInput.disabled = true;
    if (store.els.stopBtn) store.els.stopBtn.disabled = false;

    if (store.els.statusMsg) store.els.statusMsg.textContent = "Camera running (GPU)";
    toast('Camera started');
  }catch(err){
    toast('Camera error: '+err.message,'error');
  }
}

function stopAll(){
  store.isRunning = false;
  if (store.rafId) cancelAnimationFrame(store.rafId);
  store.rafId = null;
  stopMedia();

  if (store.match) store.match.enabled = false;
  
  // Reset Toggles
  store.isRecording = false;
  if (store.els.recordBtn) {
    store.els.recordBtn.textContent = '🔴 Start Rec';
    store.els.recordBtn.className = '';
  }

  store.isLearning = false;
  if (store.els.learnBtn) {
    store.els.learnBtn.textContent = '📘 Start Learning';
    store.els.learnBtn.className = '';
  }

  if (store.els.startCameraBtn) store.els.startCameraBtn.disabled = false;
  if (store.els.videoFileInput) store.els.videoFileInput.disabled = false;
  if (store.els.stopBtn) store.els.stopBtn.disabled = true;

  if (store.els.statusMsg) store.els.statusMsg.textContent = 'Stopped.';
  toast('Stopped');
}
window.stopAll = stopAll;

// ---------------------- events ----------------------
function wireEvents(){
  const E = store.els;

  E.startCameraBtn?.addEventListener('click', startCameraFlow);
  E.stopBtn?.addEventListener('click', stopAll);

  // --- RECORDING TOGGLE ---
  E.recordBtn?.addEventListener('click', () => {
    if (!store.isRecording) {
      // Start
      store.recordedData = [];
      store.isRecording = true;
      E.recordBtn.textContent = '⬛ Stop & Save';
      E.recordBtn.className = 'active-red';
      toast('Recording started...');
    } else {
      // Stop
      store.isRecording = false;
      E.recordBtn.textContent = '🔴 Start Rec';
      E.recordBtn.className = '';
      
      if (store.recordedData.length > 5) {
        if(confirm(`Recorded ${store.recordedData.length} frames. Download CSV?`)){
          downloadCSVData(store.recordedData);
        }
      } else {
        toast('Recording too short', 'error');
      }
    }
  });

  // --- LEARNING TOGGLE ---
  E.learnBtn?.addEventListener('click', () => {
    if (!store.isLearning) {
      // Start
      store.learningData = [];
      store.isLearning = true;
      E.learnBtn.textContent = '⬛ End Learning';
      E.learnBtn.className = 'active-blue';
      toast('Learning... perform the move.');
    } else {
      // Stop
      store.isLearning = false;
      E.learnBtn.textContent = '📘 Start Learning';
      E.learnBtn.className = '';
      
      if (store.learningData.length > 30) {
        // Learn from the captured buffer
        const res = learnTemplateFromRows({ rows: store.learningData, minReps: 3 });
        if (!res.ok){ toast(`Learn failed: ${res.reason}`,'error'); return; }
        toast(`Template learned • ref=${res.refKey} • T≈${res.T_avg.toFixed(2)}s`);
        store.match = { enabled:false, refKey: res.refKey, T: res.T_avg, phase:0, lastT: null, state:0 };
      } else {
        toast('Not enough data to learn', 'error');
      }
    }
  });

  // --- CSV IMPORT ---
  E.csvImportInput?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if(!file) return;
    await loadCsvFile(file);
    e.target.value = ''; // Reset so same file can be loaded again
  });

  // File input (uploaded video)
  E.videoFileInput?.addEventListener('change', async (event)=>{
    const file = event.target.files?.[0]; if (!file) return;
    try{
      await tf.ready(); try{ await tf.setBackend('webgl'); }catch{}
      if (!store.detector) await initBlazePoseMediaPipe();

      store.isCamera = false; 
      await startFile(file);

      if (E.refVideo){
        const url = URL.createObjectURL(file);
        E.refVideo.src = url;
        E.refVideo.style.display = '';
        try { await E.refVideo.play(); } catch {}
      }

      if (!store.isRunning){
        store.isRunning = true;
        requestAnimationFrame(detectPoseLoop);
      }
      E.startCameraBtn.disabled = true;
      E.videoFileInput.disabled = true;
      E.stopBtn.disabled = false;

      toast('Video loaded');
    }catch(err){
      toast('Video error: '+err.message,'error');
    }
  });

  // Camera switch
  E.cameraSelect?.addEventListener('change', async (e)=>{
    if (!store.detector) await initBlazePoseMediaPipe();
    store.isCamera = true;
    await startCamera(e.target.value);
    if (!store.isRunning){ store.isRunning = true; requestAnimationFrame(detectPoseLoop); }
    toast('Camera switched');
  });

  // Files panel
  if (E.toggleFilesBtn){
    E.toggleFilesBtn.addEventListener('click', async ()=>{
      await loadMyFiles();
      if (E.filesPanel) E.filesPanel.style.display = (E.filesPanel.style.display==='block' ? 'none' : 'block');
    });
  }
  if (E.filesTable) E.filesTable.addEventListener('click', handleFilesAction);

  // Auth
  E.signOutBtn?.addEventListener('click', signOut);
  store.supabase.auth.onAuthStateChange?.(async (_evt, session) => {
    updateAuthUI(session?.user || null);
  });

  // Live Match
  E.liveMatchBtn?.addEventListener('click', async ()=>{
    if (!store.template){ toast('Learn from video first.','error'); return; }
    try{
      await tf.ready(); try{ await tf.setBackend('webgl'); }catch{}
      if (!store.detector) await initBlazePoseMediaPipe();

      store.isCamera = true;
      store.match = store.match || {};
      store.match.enabled = true;
      store.match.phase = 0; store.match.lastT = null; store.match.state = 0;

      await startCamera(store.els.cameraSelect?.value || null);

      if (!store.isRunning){ store.isRunning = true; requestAnimationFrame(detectPoseLoop); }

      toast('Live match started');
    }catch(err){
      toast('Live error: '+err.message,'error');
    }
  });
}

// ---------------------- bootstrap ----------------------
(async function bootstrap(){
  bindEls();
  initAnalysis(); // Bind analysis UI events

  if (store.els.statusMsg) store.els.statusMsg.textContent = "Initializing TensorFlow (GPU)...";
  await tf.ready();
  try{ await tf.setBackend('webgl'); }
  catch(e){ console.warn("WebGL unavailable, backend:", tf.getBackend()); }
  if (store.els.statusMsg) store.els.statusMsg.textContent = "Ready.";

  initSupabase();
  try { await listCameras(); } catch {}

  initGraphBG(); renderGraph();
  initFFT();

  const { data:{ user } } = await store.supabase.auth.getUser();
  updateAuthUI(user || null);
  if (user){ await loadMyFiles(); }

  wireEvents();
  toast('Ready');
})();