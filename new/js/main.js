import { store } from './store.js';
import { toast } from './toast.js';
import { initKeyboardShortcuts } from './utils.js';

import {
  initSupabase,
  updateAuthUI,
  signOut,
  loadMyFiles,
  handleFilesAction,
} from './auth.js';

import { listCameras, startCamera, startFile, stopMedia } from './camera.js';
import { initPoseDetector, detectPoseLoop, clearSetupChecks, startCalibration, cancelCalibration, resetView } from './pose.js';
import { resetPlaneCalibration } from './angles.js';
import { useProfileCalibration, resetWho } from './who.js';
import { initGraphBG, renderGraph } from './graph.js';
import { learnTemplateFromRows } from './template.js';
import { initAnalysis, loadCsvFile, showAnalysis } from './analysis.js';
import { analyzeVideoFrames } from './videoAnalysis.js';
import { initRepCounterUI, resetReps, showRepCounter, finishReps, startCameraCoach } from './repCounterUI.js';
import { initWorkoutUI, setsSavedSince } from './workoutUI.js';
import { initWorkoutView, openWorkout } from './workoutView.js';
import { keepScreenOn } from './wakeLock.js';
import { initAppInstall, keepLoaded } from './appInstall.js';
import { initHome, renderHome } from './home.js';

// ---------------------- screens ----------------------
// Home while nothing runs, the video with the training panel while the camera or a video runs (body.running, set by
// showRepCounter). "More" in the bottom bar opens the other buttons (models, calibration, video files, recording);
// "Details" under the count opens the plots (each rep against the first reps, the angles).
function showMore(open) {
  document.body.classList.toggle('more-open', open);
  document.getElementById('moreBtn')?.setAttribute('aria-expanded', String(open));
  if (open) document.querySelector('.controls')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function showDetails(open) {
  document.body.classList.toggle('details-open', open);
  const btn = document.getElementById('detailsBtn');
  if (btn) { btn.setAttribute('aria-expanded', String(open)); btn.textContent = open ? 'Hide details' : 'Details'; }
  if (open) document.getElementById('details')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function showStage() {
  showMore(false);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------------- bind DOM ----------------------
function bindEls() {
  const byId = (id) => document.getElementById(id);

  Object.assign(store.els, {
    // Media
    video: byId('video'), refVideo: byId('refVideo'),
    canvas: byId('canvas'), ctx: byId('canvas')?.getContext('2d'),
    hudCanvas: byId('hudCanvas'), hctx: byId('hudCanvas')?.getContext('2d'),
    graphCanvas: byId('graphCanvas'), gctx: byId('graphCanvas')?.getContext('2d'),

    // Snapshots
    snapMax: byId('snapMax'), snapMin: byId('snapMin'),
    snapMaxCtx: byId('snapMax')?.getContext('2d'), snapMinCtx: byId('snapMin')?.getContext('2d'),

    // Controls
    startCameraBtn: byId('startCameraBtn'),
    stopBtn: byId('stopBtn'),
    videoFileInput: byId('videoFile'),
    analyzeVideoInput: byId('analyzeVideoFile'),

    // Toggles
    recordBtn: byId('recordBtn'),
    learnBtn: byId('learnBtn'),

    toggleFilesBtn: byId('toggleFilesBtn'),
    filesPanel: byId('filesPanel'), filesTable: byId('filesTable'),

    signOutBtn: byId('signOutBtn'), userBadge: byId('userBadge'), avatar: byId('avatar'),
    liveMatchBtn: byId('liveMatchBtn'),
    modelSelect: byId('modelSelect'),
    cameraSelect: byId('cameraSelect'), statusMsg: byId('statusMsg'), perfMsg: byId('perfMsg'),
    setupMsg: byId('setupMsg'),
    toggleAnglesBtn: byId('toggleAnglesBtn'),
    planeModeSelect: byId('planeModeSelect'),
    togglePlane3DBtn: byId('togglePlane3DBtn'),
    calibrateBtn: byId('calibrateBtn'),

    // Analysis
    csvImportInput: byId('csvImport'),
    analysisOverlay: byId('analysisOverlay'),
    analysisChart: byId('analysisChart'),
    analysisSource: byId('analysisSource'),
    analysisCoverage: byId('analysisCoverage'),
    analysisStats: byId('analysisStats'),
    analysisRhythm: byId('analysisRhythm'),
    analysisReps: byId('analysisReps'),
    analysisTempo: byId('analysisTempo'),
    closeAnalysisBtn: byId('closeAnalysisBtn'),
    downloadCsvBtn: byId('downloadCsvBtn'),
    downloadReportBtn: byId('downloadReportBtn'),

    // Heart rate
    hrPanel: byId('hrPanel'),
    hrValue: byId('hrValue'),
    hrQuality: byId('hrQuality'),
    hrMeterFill: byId('hrMeterFill'),
    toggleHRBtn: byId('toggleHRBtn'),
  });

  // the status line says nothing worth a line when it only says "Ready." (hidden by CSS; the text stays for code and tests)
  const status = byId('statusMsg');
  if (status) {
    const quiet = () => { status.dataset.quiet = String(!status.textContent.trim() || status.textContent.trim() === 'Ready.'); };
    new MutationObserver(quiet).observe(status, { childList: true, characterData: true, subtree: true });
    quiet();
  }

  byId('moreBtn')?.addEventListener('click', () => showMore(!document.body.classList.contains('more-open')));
  byId('detailsBtn')?.addEventListener('click', () => showDetails(!document.body.classList.contains('details-open')));
  byId('tabTrain')?.addEventListener('click', () => { showMore(false); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  window.addEventListener('workoutclosed', renderHome);

  // Click canvas to pause/play uploaded video
  if (store.els.canvas && store.els.video) {
    store.els.canvas.addEventListener('click', async () => {
      const v = store.els.video;
      try { if (!store.isCamera) { if (v.paused) await v.play(); else v.pause(); } } catch { }
    });
  }

  if (store.els.video) {
    store.els.video.loop = true;
    store.els.video.onended = async () => {
      try { store.els.video.currentTime = 0; await store.els.video.play(); } catch { }
    };
  }

  // Toggle angles overlay
  const anglesBtn = store.els.toggleAnglesBtn;
  if (anglesBtn) {
    anglesBtn.addEventListener('click', () => {
      store.showAngles = !store.showAngles;
      anglesBtn.setAttribute('aria-pressed', store.showAngles ? 'true' : 'false');
      anglesBtn.textContent = store.showAngles ? 'Hide angles' : 'Show angles';
    });
  }
  // Plane mode selector
  if (store.els.planeModeSelect) {
    store.els.planeModeSelect.value = store.planeMode || 'side';
    store.els.planeModeSelect.addEventListener('change', (e) => {
      store.planeMode = e.target.value;
      if (store.useModel3D) {
        store.angEma = {};
      }
    });
  }

  // Toggle model 3D planar angles
  if (store.els.togglePlane3DBtn) {
    const btn = store.els.togglePlane3DBtn;
    const updateLabel = () => {
      btn.textContent = store.useModel3D ? 'Use Model 3D: On' : 'Use Model 3D: Off';
      btn.setAttribute('aria-pressed', store.useModel3D ? 'true' : 'false');
    };
    updateLabel();
    btn.addEventListener('click', () => {
      store.useModel3D = !store.useModel3D;
      store.angEma = {};
      updateLabel();
      toast(store.useModel3D ? 'Model 3D planar angles enabled' : 'Model 3D planar angles disabled');
      if (store.useModel3D && !(store.currentModel || '').startsWith('blazepose')) {
        toast('Tip: Model 3D works best with BlazePose', 'ok', 2600);
      }
    });
  }

  // Calibration: about 2 s standing still, facing the camera (pose.js); a second click cancels it
  if (store.els.calibrateBtn) {
    store.els.calibrateBtn.addEventListener('click', () => {
      if (!store.isRunning) { toast('Start the camera (or a video) first', 'error'); return; }
      if (store.calibrating) { cancelCalibration(); toast('Calibration cancelled'); return; }
      startCalibration();
      toast('Calibrating: stand facing the camera, arms relaxed, legs straight, and hold still for 2 s', 'info', 4000);
    });
  }

  // Toggle heart rate
  if (store.els.toggleHRBtn) {
    const btn = store.els.toggleHRBtn;
    const updateLabel = () => {
      btn.textContent = store.rppg?.enabled ? 'Heart rate: on' : 'Heart rate: off';
      btn.setAttribute('aria-pressed', store.rppg?.enabled ? 'true' : 'false');
      if (store.els.hrPanel) store.els.hrPanel.style.display = store.rppg?.enabled ? '' : 'none';
    };
    updateLabel();
    btn.addEventListener('click', () => {
      if (!store.rppg) return;
      store.rppg.enabled = !store.rppg.enabled;
      if (!store.rppg.enabled) {
        store.rppg.buffer = [];
        store.rppg.bpm = NaN;
        store.rppg.quality = 0;
      }
      updateLabel();
    });
  }
}

// ---------------------- flows ----------------------
async function startCameraFlow() {
  try {
    // 1. Force WebGL for GPU
    await tf.ready();
    try {
      await tf.setBackend('webgl');
      console.log('TF.js Backend:', tf.getBackend());
    } catch (e) {
      console.warn('WebGL unavailable, using cpu/wasm');
    }

    // Initialize detector with selected model
    const selectedModel = store.els.modelSelect?.value || 'movenet-lightning';
    await initPoseDetector(selectedModel);
    keepLoaded();   // the pose model, kept for offline use

    store.isCamera = true;
    await startCamera(store.els.cameraSelect?.value || null);
    resetReps();
    showRepCounter(true);
    startCameraCoach();
    store.cameraStartedAt = Date.now();   // sets saved from now on are this camera session's (summary on Stop)
    resetWho();   // look again who stands in front of the camera

    if (!store.isRunning) {
      store.isRunning = true;
      requestAnimationFrame(detectPoseLoop);
    }

    if (store.els.startCameraBtn) store.els.startCameraBtn.disabled = true;
    if (store.els.videoFileInput) store.els.videoFileInput.disabled = true;
    if (store.els.stopBtn) store.els.stopBtn.disabled = false;

    if (store.els.statusMsg) store.els.statusMsg.textContent = "Camera running";
    toast('Camera started');
    showStage();
    // the screen stays on during the workout (said in the status line when the phone agrees)
    keepScreenOn(true).then((on) => {
      const s = store.els.statusMsg;
      if (on && store.isRunning && s?.textContent === 'Camera running') s.textContent = 'Camera running · screen stays on';
    });
  } catch (err) {
    toast('Camera error: ' + err.message, 'error');
  }
}

function stopAll() {
  store.videoAnalysis?.cancel();
  keepScreenOn(false);
  store.isRunning = false;
  if (store.rafId) cancelAnimationFrame(store.rafId);
  store.rafId = null;
  stopMedia();
  clearSetupChecks();
  cancelCalibration();
  resetView();
  finishReps();   // the last set is kept (and saved) even when stopped during its rest
  showRepCounter(false);
  showDetails(false);
  renderHome();
  // after a workout with the camera: its summary
  const since = store.cameraStartedAt;
  store.cameraStartedAt = null;
  if (since) setsSavedSince(since).then((n) => { if (n) openWorkout('now'); }).catch(() => {});

  if (store.match) store.match.enabled = false;

  // Reset Toggles
  store.isRecording = false;
  if (store.els.recordBtn) {
    store.els.recordBtn.textContent = 'Start recording';
    store.els.recordBtn.className = '';
  }

  store.isLearning = false;
  if (store.els.learnBtn) {
    store.els.learnBtn.textContent = 'Start learning';
    store.els.learnBtn.className = '';
  }

  if (store.els.startCameraBtn) store.els.startCameraBtn.disabled = false;
  if (store.els.videoFileInput) store.els.videoFileInput.disabled = false;
  if (store.els.stopBtn) store.els.stopBtn.disabled = true;

  if (store.els.statusMsg) store.els.statusMsg.textContent = 'Stopped.';
  toast('Stopped');
}
window.stopAll = stopAll;

// How a recording's angles were made, stored with it (CSV metadata line, report): the analysis needs the plane and
// the calibration to measure the angles again from the keypoints. counter: '3d' when the live rep counter counted on
// true 3D joint angles (BlazePose Lite, repCounterUI.js setCounterPath), which are not in the rows (they keep the
// frame's own angles); absent when it counted on those (2D).
function recordingMeta(source) {
  const v = store.els.video, cal = store.calibration;
  return {
    source, model: store.currentModel, angles: 'clinical', plane: store.planeMode, angles3D: store.useModel3D,
    ...(store.counter3D ? { counter: '3d' } : {}),
    calibration: cal ? { wFront: cal.wFront, created: cal.created } : null,
    frame: v?.videoWidth ? [v.videoWidth, v.videoHeight] : null,
    recorded: new Date().toISOString(),
  };
}

// ---------------------- events ----------------------
function wireEvents() {
  const E = store.els;

  E.startCameraBtn?.addEventListener('click', startCameraFlow);
  E.stopBtn?.addEventListener('click', stopAll);

  // --- RECORDING TOGGLE ---
  // also called by the detection loop when a played video loops back (the second pass would repeat the data)
  store.stopRecording = (why) => {
    if (!store.isRecording) return;
    store.isRecording = false;
    E.recordBtn.textContent = 'Start recording';
    E.recordBtn.className = '';
    if (why) toast(why);

    if (store.recordedData.length > 5) {
      // straight to the analysis (it offers the CSV download)
      showAnalysis(store.recordedData, recordingMeta(store.isCamera ? 'Camera recording' : 'Recording of video playback'));
    } else {
      toast('Recording too short', 'error');
    }
  };
  E.recordBtn?.addEventListener('click', () => {
    if (store.isRecording) { store.stopRecording(); return; }
    store.recordedData = [];
    store.isRecording = true;
    resetReps();   // the live count then covers exactly the recording
    E.recordBtn.textContent = 'Stop and save';
    E.recordBtn.className = 'active-red';
    toast('Recording started...');
  });

  // --- LEARNING TOGGLE ---
  E.learnBtn?.addEventListener('click', () => {
    if (!store.isLearning) {
      // Start
      store.learningData = [];
      store.isLearning = true;
      E.learnBtn.textContent = 'End learning';
      E.learnBtn.className = 'active-blue';
      toast('Learning... perform the move.');
    } else {
      // Stop
      store.isLearning = false;
      E.learnBtn.textContent = 'Start learning';
      E.learnBtn.className = '';

      if (store.learningData.length > 30) {
        // Learn from the captured buffer
        const res = learnTemplateFromRows({ rows: store.learningData, minReps: 3 });
        if (!res.ok) { toast(`Learn failed: ${res.reason}`, 'error'); return; }
        toast(`Template learned • ref=${res.refKey} • T≈${res.T_avg.toFixed(2)}s`);
        store.match = { enabled: false, refKey: res.refKey, T: res.T_avg, phase: 0, lastT: null, state: 0 };
      } else {
        toast('Not enough data to learn', 'error');
      }
    }
  });

  // --- CSV IMPORT ---
  E.csvImportInput?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    await loadCsvFile(file);
    e.target.value = ''; // Reset so same file can be loaded again
  });

  // Model selector
  E.modelSelect?.addEventListener('change', async (e) => {
    const modelType = e.target.value;
    toast(`Switching to ${modelType}...`);
    try {
      await initPoseDetector(modelType);
      // If already running, restart detection
      if (store.isRunning && store.isCamera) {
        // Just reinitialize detector, camera is already running
        toast('Model switched successfully');
      }
    } catch (err) {
      toast(`Model switch failed: ${err.message}`, 'error');
    }
  });

  // File input (uploaded video)
  E.videoFileInput?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      await tf.ready(); try { await tf.setBackend('webgl'); } catch { }
      const selectedModel = E.modelSelect?.value || 'movenet-lightning';
      if (!store.detector) await initPoseDetector(selectedModel);

      store.isCamera = false;
      await startFile(file);
      resetReps();
      showRepCounter(true);

      if (E.refVideo) {
        const url = URL.createObjectURL(file);
        E.refVideo.src = url;
        E.refVideo.style.display = '';
        try { await E.refVideo.play(); } catch { }
      }

      if (!store.isRunning) {
        store.isRunning = true;
        requestAnimationFrame(detectPoseLoop);
      }
      E.startCameraBtn.disabled = true;
      E.videoFileInput.disabled = true;
      E.stopBtn.disabled = false;

      toast('Video loaded');
      showStage();
      keepScreenOn(true);
    } catch (err) {
      toast('Video error: ' + err.message, 'error');
    }
  });

  // Frame-accurate analysis of a video file: every frame, each with its exact time (slower than real time)
  E.analyzeVideoInput?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // so the same file can be analyzed again
    if (!file) return;
    if (store.isRunning) stopAll();
    // nothing else may take over the video element or the detector while frames are being analyzed
    const busy = (on) => {
      for (const el of [E.startCameraBtn, E.videoFileInput, E.analyzeVideoInput, E.liveMatchBtn, E.cameraSelect, E.modelSelect]) {
        if (el) el.disabled = on;
      }
      if (E.stopBtn) E.stopBtn.disabled = !on;
    };
    try {
      await tf.ready(); try { await tf.setBackend('webgl'); } catch { }
      // the detector's own smoothing adds lag, so analysis uses an unsmoothed detector
      await initPoseDetector(E.modelSelect?.value || 'movenet-lightning', { smoothing: false });
      store.isCamera = false;
      busy(true);
      keepScreenOn(true);   // the analysis pauses when the phone turns its screen off
      resetReps();
      showRepCounter(true);
      const { rows, cancelled, coverage } = await analyzeVideoFrames(file, {
        onProgress: (fraction, frames) => {
          if (E.statusMsg) E.statusMsg.textContent = `Analyzing every frame… ${Math.round(100 * fraction)}% (${frames} frames)`;
        },
      });
      store.recordedData = rows;
      // how many of the file's frames were analysed: said plainly, and as a warning when it is not all of them
      if (E.statusMsg) E.statusMsg.textContent = `${cancelled ? 'Stopped' : 'Done'}: ${coverage.text}`;
      if (!coverage.complete && !cancelled) toast(`Analysis incomplete: ${coverage.text}`, 'error');
      if (rows.length > 5) {
        showAnalysis(rows, { ...recordingMeta(`${file.name} (every frame${cancelled ? ', stopped early' : ''})`), coverage });
      }
    } catch (err) {
      toast('Video analysis error: ' + err.message, 'error');
    } finally {
      // live modes create their own (smoothed) detector again
      try { await store.detector?.dispose(); } catch { }
      store.detector = null;
      busy(false);
      keepScreenOn(false);
      showRepCounter(false);   // back to the home screen (the analysis opens over it)
    }
  });

  // Camera switch
  E.cameraSelect?.addEventListener('change', async (e) => {
    const selectedModel = E.modelSelect?.value || 'movenet-lightning';
    if (!store.detector) await initPoseDetector(selectedModel);
    store.isCamera = true;
    await startCamera(e.target.value);
    showRepCounter(true);
    if (!store.isRunning) { store.isRunning = true; requestAnimationFrame(detectPoseLoop); }
    keepScreenOn(true);
    toast('Camera switched');
  });

  // Files panel
  if (E.toggleFilesBtn) {
    E.toggleFilesBtn.addEventListener('click', async () => {
      await loadMyFiles();
      if (E.filesPanel) E.filesPanel.style.display = (E.filesPanel.style.display === 'block' ? 'none' : 'block');
    });
  }
  if (E.filesTable) E.filesTable.addEventListener('click', handleFilesAction);

  // Auth
  E.signOutBtn?.addEventListener('click', signOut);

  // Live Match
  E.liveMatchBtn?.addEventListener('click', async () => {
    if (!store.template) { toast('Learn from video first.', 'error'); return; }
    try {
      await tf.ready(); try { await tf.setBackend('webgl'); } catch { }
      const selectedModel = E.modelSelect?.value || 'movenet-lightning';
      if (!store.detector) await initPoseDetector(selectedModel);

      store.isCamera = true;
      store.match = store.match || {};
      store.match.enabled = true;
      store.match.phase = 0; store.match.lastT = null; store.match.state = 0;

      await startCamera(store.els.cameraSelect?.value || null);
      resetReps();
      showRepCounter(true);

      if (!store.isRunning) { store.isRunning = true; requestAnimationFrame(detectPoseLoop); }
      keepScreenOn(true);

      toast('Live match started');
    } catch (err) {
      toast('Live error: ' + err.message, 'error');
    }
  });
}

// Name of the GPU the browser renders with (an integrated GPU can be several times slower than a discrete one).
function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const raw = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    if (/SwiftShader|llvmpipe|Software/i.test(raw)) return 'none – software rendering (very slow)';
    // "ANGLE (NVIDIA, NVIDIA Quadro P600 (0x00001CBC) Direct3D11 vs_5_0 ps_5_0, D3D11)" -> "NVIDIA Quadro P600"
    const field = raw.startsWith('ANGLE (') ? raw.split(',')[1] ?? raw : raw;
    return field.replace(/\(0x[0-9a-f]+\)/i, '').replace(/\s+(Direct3D|OpenGL|Vulkan|Metal).*$/i, '').trim() || 'unknown';
  } catch { return 'unknown'; }
}

// ---------------------- bootstrap ----------------------
(async function bootstrap() {
  bindEls();
  initAppInstall();
  initRepCounterUI();
  initWorkoutUI();
  initWorkoutView();
  initHome();
  // the calibration of the person training (each person has their own), again whenever someone else trains
  const ownCalibration = () => useProfileCalibration().then((changed) => { if (changed) { resetPlaneCalibration(); resetView(); } }).catch(() => {});
  await ownCalibration();
  window.addEventListener('traininglogchange', ownCalibration);
  initAnalysis(); // Bind analysis UI events
  initKeyboardShortcuts(); // Initialize keyboard shortcuts

  if (store.els.statusMsg) store.els.statusMsg.textContent = "Initializing TensorFlow (GPU)...";
  await tf.ready();
  try { await tf.setBackend('webgl'); }
  catch (e) { console.warn("WebGL unavailable, backend:", tf.getBackend()); }
  store.gpuName = gpuName();

  try { await listCameras(); } catch { }
  initGraphBG(); renderGraph();
  wireEvents();

  // Cloud sign-in is optional: without a configured project, or if its script did not load, the app works offline.
  if (initSupabase()) {
    store.supabase.auth.onAuthStateChange?.(async (_evt, session) => {
      updateAuthUI(session?.user || null);
    });
    try {
      const { data: { user } } = await store.supabase.auth.getUser();
      updateAuthUI(user || null);
      if (user) { await loadMyFiles(); }
    } catch (err) {
      console.warn('Cloud sign-in unavailable:', err);
    }
  }

  if (store.els.statusMsg) store.els.statusMsg.textContent = "Ready.";

})();
