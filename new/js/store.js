// js/store.js
export const store = {
  // DOM
  els: {
    video: null, canvas: null, ctx: null,
    hudCanvas: null, hctx: null,
    graphCanvas: null, gctx: null,

    startCameraBtn: null, stopBtn: null, videoFileInput: null,
    recordBtn: null, learnBtn: null,

    saveCloudBtn: null, toggleFilesBtn: null,
    filesPanel: null, filesTable: null,
    cameraSelect: null, statusMsg: null, perfMsg: null, setupMsg: null,
    googleBtn: null, signOutBtn: null, userBadge: null, avatar: null,
    toggleAnglesBtn: null,
    planeModeSelect: null, togglePlane3DBtn: null, calibrateBtn: null,

    // Analysis UI
    csvImportInput: null,
    analysisOverlay: null,
    analysisChart: null,
    analysisStats: null,
    analysisRhythm: null,
    closeAnalysisBtn: null,

    // Snapshots
    snapMax: null, snapMin: null,
    snapMaxCtx: null, snapMinCtx: null,

    // Heart rate
    hrPanel: null, hrValue: null, hrQuality: null, hrMeterFill: null, toggleHRBtn: null,
  },

  // Detector / loop
  detector: null,
  isRunning: false,
  isCamera: false,
  rafId: null,
  showAngles: false,

  // rPPG (heart rate): experimental and face-based, so opt-in
  rppg: {
    enabled: false,
    bpm: NaN,
    quality: 0,
    buffer: [],
    roi: null,
    lastSampleMs: 0,
    prevEyeMid: null,
    lastLuma: NaN,
  },

  // Recording / learning
  isRecording: false,
  recordedData: [],
  isLearning: false,
  learningData: [],

  // Timers / rates
  // DETECT_HZ is only a ceiling: detection runs on each new frame whenever the model is free
  UI_HZ: 15, HIST_HZ: 12, DETECT_HZ: 60,
  HOLD_MS: 240, SCORE_THR: 0.3,
  lastDetMs: 0, lastUIms: 0, lastHistMs: 0, lastVF: -1,
  lastPose: null, lastGoodMs: 0,

  // Angles / rhythm
  KEYS: ['AL','AR','EL','ER','HL','HR','KL','KR','TL','TR'],
  angRaw: {}, angEma: {},
  angRaw2D: {}, angEma2D: {},
  EMA_ALPHA: 0.3,
  planeMode: 'side',
  useModel3D: false,
  // the rep counter counts on true 3D joint angles (BlazePose Lite; repCounterUI.js setCounterPath)
  counter3D: false,
  planeScores: {},
  planeOrientation: { frontness: NaN, sideness: NaN, yaw: NaN },
  // the person's own proportions (calibration.js), the capture in progress, and the current view correction
  calibration: null, calibrating: null, view: null,

  // -------- NEW: Distances (pixels) ----------
  // Distances are NOT added to KEYS so your graph/HUD logic stays unchanged.
  DIST_KEYS: [
    // widths (useful for scale + checking lateral orientation)
    'SW',  // shoulder width
    'HW',  // hip width

    // arms
    'UA_L','UA_R',  // upper arm: shoulder->elbow
    'LA_L','LA_R',  // lower arm: elbow->wrist

    // legs
    'TH_L','TH_R',  // thigh: hip->knee
    'SH_L','SH_R',  // shin: knee->ankle

    // torso segments
    'TS_L','TS_R',  // shoulder->hip (left/right)
  ],
  distRaw: {},
  distEma: {},
  DIST_ALPHA: 0.25,

  // Calibration bucket (ratios + max observed ratios for foreshortening robustness)
  calib: {
    // reference widths (EMA, pixels)
    shoulderW_px: NaN,
    hipW_px: NaN,

    // normalized ratios (EMA): limb_len / ref_width
    ratiosEma: {},

    // max observed ratios: helps estimate “true” length despite foreshortening
    ratiosMax: {},

    // convenient debug timestamp
    lastUpdateMs: 0,
  },

  // CSV / graph (Rolling buffer)
  WINDOW_S: 20, MAX_ROWS: 30000, startTime: 0, rows: [],
  TOP_PAD: 12, BOT_PAD: 28, CUR_BAND_H: 46, X_STEP: 2,
  gbg: null, gbx: null, gimg: null, gix: null, graphX: 0,

  // Supabase
  supabase: null, BUCKET: 'csvs',
};
