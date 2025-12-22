export const store = {
  // DOM
  els: {
    video: null, canvas: null, ctx: null,
    hudCanvas: null, hctx: null,
    graphCanvas: null, gctx: null,
    startCameraBtn: null, stopBtn: null, videoFileInput: null,
    
    // Button refs
    recordBtn: null, learnBtn: null, 
    
    // Files / Auth
    saveCloudBtn: null, toggleFilesBtn: null, // (Legacy cloud save btn removed from main UI but kept in store if needed)
    filesPanel: null, filesTable: null,
    cameraSelect: null, statusMsg: null,
    googleBtn: null, signOutBtn: null, userBadge: null, avatar: null,
    toggleAnglesBtn: null,

    // Analysis UI
    csvImportInput: null,
    analysisOverlay: null,
    analysisChart: null,
    analysisStats: null,
    analysisRhythm: null,
    closeAnalysisBtn: null,
    
    // Snapshots
    snapMax: null, snapMin: null, snapMaxCtx: null, snapMinCtx: null,
  },

  // Detector / loop
  detector: null,
  isRunning: false,
  isCamera: false,
  rafId: null,
  showAngles: false,

  // --- NEW STATES ---
  isRecording: false,
  recordedData: [], // Stores specific recording buffer
  isLearning: false,
  learningData: [], // Stores specific learning buffer

  // Timers / rates
  UI_HZ: 15, HIST_HZ: 12, DETECT_HZ: 30, HOLD_MS: 240, SCORE_THR: 0.3,
  lastDetMs: 0, lastUIms: 0, lastHistMs: 0, lastVF: -1,
  lastPose: null, lastGoodMs: 0,

  // Angles / rhythm
  KEYS: ['AL','AR','EL','ER','HL','HR','KL','KR','TL','TR'],
  angRaw: {}, angEma: {},
  EMA_ALPHA: 0.3,
  state: {}, crossingTimes: {}, totalCross: {}, paceRPM: {},

  // CSV / graph (Rolling buffer)
  WINDOW_S: 20, MAX_ROWS: 30000, startTime: 0, rows: [],
  TOP_PAD: 12, BOT_PAD: 28, CUR_BAND_H: 46, X_STEP: 2,
  gbg: null, gbx: null, gimg: null, gix: null, graphX: 0,

  // Supabase
  supabase: null, BUCKET: 'csvs',
  
  // Chart instance
  chartInstance: null
};