// js/analysis.js
// Analysis view for one recording (just recorded, analysed from a video, or imported from CSV). The timing engine
// finds the sets, the reps, the global period and the periods inside it; each cycle is checked for measurement
// quality, and range of motion is measured per cycle, with left/right symmetry. All results are for the whole
// recording; zooming the chart is only for looking closer.

import { store } from './store.js';
import { toast } from './toast.js';
import { FULL_NAMES, GRAPH } from './constants.js';
import { analyzeTiming, TIMING_DEFAULTS } from './timing/index.js';
import { isNum, median, quantile, robustSigma, resampleUniform, butter2Lowpass, filtfilt } from './timing/dsp.js';
import { downloadCSVData, poseFromRow } from './csv.js';
import { downloadFile } from './utils.js';
import { viewOffset, projectionErrorBound } from './quality.js';
import { bodyAngles2D } from './angles.js';
import { viewOverTime, viewCorrection, viewPose } from './calibration.js';
import { countReps } from './repCounter.js';
import { renderTempoBox } from './tempoView.js';

const KEYS = ['AL', 'AR', 'EL', 'ER', 'HL', 'HR', 'KL', 'KR', 'TL', 'TR'];
const FLEX_KEYS = ['EL', 'ER', 'HL', 'HR', 'KL', 'KR'];
const SHORT = {
  AL: 'left shoulder', AR: 'right shoulder', EL: 'left elbow', ER: 'right elbow', HL: 'left hip', HR: 'right hip',
  KL: 'left knee', KR: 'right knee', TL: 'trunk (left)', TR: 'trunk (right)',
};
// a joint counts as moving when its range is at least MIN_ROM and twice what keypoint noise alone would produce
const MIN_ROM = 10;
// Quality check per cycle. A joint is well seen when the median score of its keypoints reaches CONF_SEEN (side-on,
// the far side usually is not). A cycle is questionable when a well-seen moving joint drops below CONF_LOW or misses
// more than MISSING_MAX of its frames, the body is partly out of frame in more than OUT_MAX of them, the camera view
// may distort 2D angles by more than VIEW_ERR_MAX degrees, or the body fills less than SIZE_MIN of the frame.
// Range of motion uses only clean cycles when there are at least MIN_CLEAN of them.
const QUALITY = { CONF_SEEN: 0.5, CONF_LOW: 0.4, MISSING_MAX: 0.2, OUT_MAX: 0.1, VIEW_ERR_MAX: 5, SIZE_MIN: 0.3, MIN_CLEAN: 3 };
// one clearly different colour per joint; both sides share it and the right side is dashed
const PAIR_COLORS = { AL: '#f6c344', EL: '#c084fc', HL: '#34d399', KL: '#60a5fa', TL: '#f87171' };
const DISCLAIMER = 'Angles are 2D projections from a consumer pose model and have not been validated for clinical use.';

let chart = null;
let current = null;   // { rows, meta, result, rom, notes }

export function initAnalysis(){
  const { closeAnalysisBtn, analysisOverlay, downloadCsvBtn, downloadReportBtn } = store.els;
  closeAnalysisBtn?.addEventListener('click', () => {
    analysisOverlay.style.display = 'none';
  });
  downloadCsvBtn?.addEventListener('click', () => { if (current) downloadCSVData(current.rows, current.meta); });
  downloadReportBtn?.addEventListener('click', downloadReport);
}

export async function loadCsvFile(file) {
  if(!file) return;
  try {
    const { rows, meta } = parseCsv(await file.text());
    if (rows.length < 2) { toast('Empty CSV', 'error'); return; }
    showAnalysis(rows, { ...meta, source: meta.source || file.name });
    toast('CSV imported');
  } catch(e) {
    console.error(e);
    toast('Failed to parse CSV', 'error');
  }
}

// Leading "#" lines may carry metadata as JSON (written by this app); other lines are a header and numeric rows.
function parseCsv(text) {
  const meta = {};
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  while (lines.length && lines[0].startsWith('#')) {
    const line = lines.shift();
    try { Object.assign(meta, JSON.parse(line.slice(1))); } catch { /* a plain comment */ }
  }
  const headers = (lines.shift() || '').split(',').map((h) => h.trim());
  const rows = [];
  for (const line of lines) {
    const cols = line.split(',');
    const row = {};
    let any = false;
    headers.forEach((h, i) => {
      const v = parseFloat(cols[i]);
      row[h] = Number.isFinite(v) ? v : NaN;
      if (h !== 't' && Number.isFinite(v)) any = true;
    });
    if (isNum(row.t) && any) rows.push(row);
  }
  return { rows, meta };
}

/** Open the view for rows of { t, AL…TR [, AL_conf…] } and run the analysis. */
export function showAnalysis(rows, meta = {}) {
  const E = store.els;
  E.analysisOverlay.style.display = 'block';
  E.analysisSource.textContent = describeSource(rows, meta);
  showCoverage(E.analysisCoverage, meta.coverage);
  E.analysisRhythm.textContent = 'Analyzing…';
  E.analysisStats.replaceChildren();
  E.analysisReps.replaceChildren();
  E.analysisTempo?.replaceChildren();
  // let the view paint before the CPU-heavy analysis
  setTimeout(() => {
    const notes = [];
    // time must only move forward: a jump back (e.g. a looped video recorded twice) would overlap two passes
    let end = rows.findIndex((r, i) => i > 0 && r.t < rows[i - 1].t - 0.05);
    if (end > 0) notes.push(`Time jumps back at ${rows[end - 1].t.toFixed(2)} s (a looped video?): only the part before it is analysed.`);
    else end = rows.length;
    const data = rows.slice(0, end).map((r) => ({ ...r }));
    const converted = normalizeConvention(data, meta);
    if (converted) notes.push(converted);
    const remeasured = remeasure(data, meta);
    if (remeasured) notes.push(remeasured);
    const result = analyzeTiming(toEngineInput(data));
    const rom = rangeOfMotion(data, result, meta);
    const counted = countReps(data);   // the live rep counter on the same angles, as a cross-check
    current = { rows: data, meta: { ...meta, angles: 'clinical' }, result, rom, notes, counted };
    renderChart(data, rom);
    renderTiming(result, notes, counted, meta.counter === '3d');
    renderRom(rom);
    renderReps(result, rom);
    if (E.analysisTempo) renderTempoBox(E.analysisTempo, result, data);
  }, 30);
}

// "Analyze a video (all frames)": the frames analysed against the frames the file holds; a visible warning when
// they are not (nearly) all of them, or the analysis ended early (videoAnalysis.js coverageOf)
function showCoverage(el, c) {
  if (!el) return;
  el.hidden = !c;
  if (!c) return;
  el.textContent = c.complete ? `Coverage: ${c.text}` : `Incomplete analysis: ${c.text} Results cover only the frames analysed.`;
  el.classList.toggle('warn', !c.complete);
}

function describeSource(rows, meta) {
  const t = rows.map((r) => r.t), dur = t[t.length - 1] - t[0];
  const dts = t.slice(1).map((v, i) => v - t[i]).filter((d) => d > 0);
  const parts = [meta.source || 'Recording', `${rows.length} frames`, `${dur.toFixed(1)} s`, `${(1 / median(dts)).toFixed(1)} fps${meta.coverage?.variable ? ' (median: the frame rate varies)' : ''}`];
  if (meta.model) parts.push(`model ${meta.model}`);
  if (meta.plane) parts.push(`${meta.plane} plane${meta.angles3D ? ', 3D angles' : ''}`);
  return parts.join(' · ');
}

// Files saved before the clinical convention stored knee/elbow/hip as the internal angle (180° = straight).
// Without the metadata that new files carry, the values tell: flexion sits mostly below 100°, internal angles above.
function normalizeConvention(rows, meta) {
  if (meta.angles === 'clinical') return null;
  const vals = rows.flatMap((r) => FLEX_KEYS.map((k) => r[k]).filter(isNum));
  if (vals.length < 20 || median(vals) <= 100) return null;
  for (const r of rows) for (const k of FLEX_KEYS) if (isNum(r[k])) r[k] = 180 - r[k];
  return 'This file uses the older angle format (180° = straight); knees, elbows and hips were converted to flexion (0° = straight).';
}

// Recordings with keypoints are measured again here: the view estimate can use the frames before and after each
// moment (live only had the past), and later improvements apply to old recordings. 3D angles are kept as recorded.
// Each row gets the correction used and the error it leaves (view_offset, view_residual, view_corrected).
function remeasure(rows, meta) {
  if (meta.angles3D || !rows.some((r) => isNum(r.left_shoulder_x))) return null;
  const poses = rows.map(poseFromRow), plane = meta.plane || 'side';
  const cal = meta.calibration?.wFront > 0 ? meta.calibration : null;
  const views = viewOverTime(rows.map((r) => r.t), poses, cal);
  let corrected = 0, depth = 0;
  rows.forEach((r, i) => {
    const v = viewCorrection(views[i], plane, cal, r.size);
    const a = poses[i] ? bodyAngles2D(viewPose(poses[i], v)) : null;
    for (const k of KEYS) r[k] = a && isNum(a[k]) ? a[k] : NaN;
    Object.assign(r, {
      view_c: poses[i] ? v.c : NaN, view_yaw: v.yaw, view_offset: v.offset, view_residual: v.residual, view_corrected: v.corrected,
    });
    if (poses[i] && v.corrected) corrected++;
    if (poses[i] && v.method === 'depth') depth++;
  });
  const how = depth > corrected / 2 ? 'from how much the limbs look shortened' : cal ? 'calibrated' : 'average body proportions';
  return `Angles measured from the recorded keypoints${corrected ? `, corrected for the camera view (${how})` : ''}.`;
}

function toEngineInput(rows) {
  const hasConf = rows.some((r) => isNum(r.AL_conf));
  const input = { t: rows.map((r) => r.t), channels: {}, conf: hasConf ? {} : undefined };
  for (const k of KEYS) {
    input.channels[k] = rows.map((r) => (isNum(r[k]) ? r[k] : NaN));
    if (hasConf) input.conf[k] = rows.map((r) => (isNum(r[`${k}_conf`]) ? r[`${k}_conf`] : 0));
  }
  return input;
}

// Expected range (max − min) of m independent standard-normal samples (Blom's positions, Shore's inverse normal).
function expectedNoiseRange(m) {
  if (m < 2) return 0;
  const p = (m - 0.375) / (m + 0.25);
  return 2 * 5.5556 * (1 - ((1 - p) / p) ** 0.1186);
}

// Range of motion per cycle and joint, on lightly smoothed angles (raw extremes are pushed outward by noise).
// Cycles are anchor-to-anchor (each contains both extremes); a single rep without a period uses its own span.
// Each cycle's measurement quality is checked first and the summary uses only clean cycles when there are enough.
// `pm` is the 95% random error of one cycle's range from keypoint jitter (systematic model error not included);
// `noise` is the range jitter alone produces, so small ranges can be judged.
function rangeOfMotion(rows, result, meta) {
  const windows = [];
  (result.sets || []).forEach((s, set) => {
    if (s.ok) s.cycles.forEach((c) => windows.push({ a: c.t, b: c.t + c.duration, set, cycle: c.t, sigma: c.sigma }));
    else (s.reps || []).forEach((r, rep) => windows.push({ a: r.start, b: r.end, set, rep }));
  });
  const t = rows.map((r) => r.t), t0 = t[0];
  const fs = result.fs || 1 / median(t.slice(1).map((v, i) => v - t[i]).filter((d) => d > 0));
  const fc = Math.min(result.fc || 6, 0.4 * fs), n = Math.floor((t[t.length - 1] - t0) * fs) + 1;
  const coef = butter2Lowpass(fc, fs), padlen = Math.max(9, Math.round(3 * fs / fc));
  const band = Math.min(0.9, 2 * fc / fs);   // share of white noise that passes the filter
  const cycleSamples = median(windows.map((w) => w.b - w.a)) * 2 * fc;   // independent samples per cycle
  const per = {}, jitter = {};
  for (const k of KEYS) {
    const raw = resampleUniform(t, rows.map((r) => (isNum(r[k]) ? r[k] : NaN)), t0, fs, n, 0.25);
    const x = filtfilt(coef, raw, padlen);
    const removed = [];
    for (let i = 0; i < n; i++) if (isNum(raw[i]) && isNum(x[i])) removed.push(raw[i] - x[i]);
    jitter[k] = robustSigma(removed) * Math.sqrt(band / (1 - band));   // noise left in the smoothed angle
    per[k] = windows.map(({ a, b }) => {
      let lo = Infinity, hi = -Infinity, seen = 0;
      for (let i = Math.max(0, Math.ceil((a - t0) * fs)); i <= Math.min(n - 1, Math.floor((b - t0) * fs)); i++) {
        const v = x[i];
        if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; seen++; }
      }
      return seen >= 0.6 * (b - a) * fs ? { min: lo, max: hi, rom: hi - lo } : null;   // mostly unseen: skipped
    });
  }
  const summarize = (use) => Object.fromEntries(KEYS.map((k) => {
    const ok = per[k].filter((c, w) => c && use[w]), roms = ok.map((c) => c.rom);
    return [k, ok.length ? {
      cycles: ok.length,
      rom: median(roms), romQ1: quantile(roms, 0.25), romQ3: quantile(roms, 0.75),
      min: median(ok.map((c) => c.min)), max: median(ok.map((c) => c.max)),
      pm: 1.96 * Math.SQRT2 * jitter[k],   // a range is the difference of two extremes, each off by about the jitter
      noise: jitter[k] * expectedNoiseRange(cycleSamples),
    } : null];
  }));
  const all = summarize(windows.map(() => true));
  const moving = Object.fromEntries(KEYS.map((k) => [k, !!all[k] && all[k].rom >= Math.max(MIN_ROM, 2 * (all[k].noise || 0))]));
  const seen = jointScores(rows);
  const quality = windowQuality(rows, windows, moving, seen, meta);
  const clean = quality.map((issues) => !issues.length), nClean = clean.filter(Boolean).length;
  const cleanOnly = nClean >= QUALITY.MIN_CLEAN;
  const summary = cleanOnly ? summarize(clean) : all;
  for (const k of KEYS) if (summary[k]) summary[k].seen = seen[k];
  return { windows, per, summary, moving, quality, nClean, cleanOnly, view: cameraView(rows, meta) };
}

// Median keypoint score of each joint over the frames where a person was found (NaN for files without scores).
function jointScores(rows) {
  const found = rows.filter((r) => KEYS.some((k) => r[`${k}_conf`] > 0));
  return Object.fromEntries(KEYS.map((k) => [k, median(found.map((r) => r[`${k}_conf`]))]));
}

// Problems that make the angles of each window questionable (an empty list: clean). Checks need the per-frame
// scores and quality columns; files without them are only checked for what they have.
function windowQuality(rows, windows, moving, seen, meta) {
  const hasConf = rows.some((r) => isNum(r.AL_conf));
  const main = KEYS.filter((k) => moving[k] && !(seen[k] < QUALITY.CONF_SEEN));
  const usualSigma = median(windows.map((w) => w.sigma));
  const plane = meta.angles3D ? null : meta.plane || 'auto';   // 3D angles are measured in the body's own plane
  const share = (list, bad) => (list.length ? list.filter(bad).length / list.length : 0);
  // error the view leaves: after the correction when the angles were measured again, else of the 2D view itself.
  // The same view for the whole recording is reported once (cameraView); a cycle is flagged when its view is worse.
  const remeasured = rows.some((r) => isNum(r.view_residual));
  const viewError = (frames) => (!plane ? NaN : remeasured ? median(frames.map((r) => r.view_residual))
    : projectionErrorBound(viewOffset(median(frames.map((r) => r.yaw)), plane)));
  const viewLimit = Math.max(QUALITY.VIEW_ERR_MAX, (viewError(rows) || 0) + 3);
  return windows.map((w) => {
    const frames = rows.filter((r) => r.t >= w.a && r.t <= w.b);
    const issues = [];
    if (share(frames.map((r) => r.in_frame).filter(isNum), (v) => v < 0.99) > QUALITY.OUT_MAX) {
      issues.push('body partly out of frame');
    }
    const err = viewError(frames);
    if (err > viewLimit) issues.push(`camera view (angles could be off by up to ${Math.round(err)}°)`);
    const size = median(frames.map((r) => r.size));
    if (size < QUALITY.SIZE_MIN) issues.push(`small in frame (${Math.round(100 * size)}%)`);
    const lost = (r, k) => !isNum(r[k]) || (hasConf && r[`${k}_conf`] < TIMING_DEFAULTS.confMin);
    const missing = main.filter((k) => share(frames, (r) => lost(r, k)) > QUALITY.MISSING_MAX);
    if (missing.length) issues.push(`data missing: ${missing.map((k) => SHORT[k]).join(', ')}`);
    const unsure = hasConf ? main.filter((k) => !missing.includes(k)
      && median(frames.map((r) => r[`${k}_conf`])) < QUALITY.CONF_LOW) : [];
    if (unsure.length) issues.push(`keypoints unsure: ${unsure.map((k) => SHORT[k]).join(', ')}`);
    if (w.sigma > Math.max(3 * usualSigma, 0.02)) issues.push(`timing unsure (±${Math.round(1000 * w.sigma)} ms)`);
    return issues;
  });
}

// Typical camera view over the recording for the selected plane (null for files without the view column).
// Typical camera view over the recording for the selected plane, and what it leaves on the angles: after the view
// correction when they were measured again (remeasure), else for the 2D view itself (null without a view column).
function cameraView(rows, meta) {
  const plane = meta.plane || 'auto', calibrated = !!(meta.calibration?.wFront > 0), angles3D = !!meta.angles3D;
  const measured = rows.filter((r) => isNum(r.view_offset));
  if (measured.length) {
    return {
      yaw: median(measured.map((r) => r.view_yaw)), plane, offset: median(measured.map((r) => r.view_offset)),
      err: median(measured.map((r) => r.view_residual)),
      corrected: measured.filter((r) => r.view_corrected).length > measured.length / 2, calibrated, angles3D,
    };
  }
  const yaw = median(rows.map((r) => r.yaw));
  if (!isNum(yaw)) return null;
  const offset = viewOffset(yaw, plane);
  return { yaw, plane, offset, err: projectionErrorBound(offset), corrected: false, calibrated, angles3D };
}

// ---------- rendering ----------

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// cells are text, or { text, cls } for a styled cell
function table(headers, rows) {
  const tb = el('table', null, 'analysis-table');
  const hr = el('tr');
  headers.forEach((h) => hr.appendChild(el('th', h)));
  tb.appendChild(el('thead')).appendChild(hr);
  const body = tb.appendChild(el('tbody'));
  for (const r of rows) {
    const tr = el('tr');
    r.forEach((c) => tr.appendChild(typeof c === 'object' && c ? el('td', c.text, c.cls) : el('td', c)));
    body.appendChild(tr);
  }
  return tb;
}

// rounds like toFixed, without printing "-0"
const fmt = (v, d = 1) => (isNum(v) ? (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d) : '–');
const ms = (v) => (isNum(v) ? `${(1000 * v).toFixed(1)} ms` : '–');

function innerText(l) {
  if (l.type === 'alternating') return `alternating left/right: ${fmt(l.period, 3)} s per side`;
  if (l.type === 'repeat') return `${l.m} similar sub-movements per cycle: ${fmt(l.period, 3)} s each`;
  return `${l.channels.map((k) => FULL_NAMES[k] || k).join(', ')}: ${l.m}× per cycle (${fmt(l.period, 2)} s)`;
}

// The live rep counter's count against the timing analysis. The counter counts single movements, so it is compared
// with the movements inside each cycle when a cycle holds several (alternating sides, repeats), else with cycles.
// live3D: the recording was counted live on 3D angles (meta.counter '3d'), which the file does not hold: this recount
// is on its 2D angles, so it is named as such and not set against the live count.
function counterCheck(counted, result, live3D = false) {
  const ok = (result.sets || []).filter((s) => s.ok);
  const sets = counted.sets.length > 1 ? ` (${counted.sets.map((s) => s.count).join(' + ')})` : '';
  const exercises = counted.exercises?.length > 1
    ? ` in ${counted.exercises.length} exercises: ${counted.exercises.map((e) => `${e.n} (${e.label}) ${e.total}`).join(', ')}` : '';
  let text = `${live3D ? 'Rep counter on this file\'s 2D angles (the live count used 3D angles and can differ)' : 'Live rep counter'}: `
    + `${counted.total} rep${counted.total === 1 ? '' : 's'}${exercises || sets}`;
  // every rep of an exercise counts; those that were not full, and why
  const notFull = counted.notFull ?? [];
  if (notFull.length) {
    const why = new Map();
    for (const m of notFull) why.set(m.cue, (why.get(m.cue) ?? 0) + 1);
    text += `; ${notFull.length} not full (${[...why].map(([c, n]) => (n > 1 ? `${c} ×${n}` : c)).join(', ')})`;
  }
  // the timing analysis counts every movement, the live counter those of its exercises
  if (!ok.length || counted.exercises?.length > 1) return { text: `${text}.`, cls: 'analysis-note' };
  const engine = ok.reduce((a, s) => a + (s.inner.find((l) => l.anchors)?.count ?? s.count), 0);
  return counted.total === engine
    ? { text: `${text}, the same as this analysis.`, cls: 'analysis-note' }
    : { text: `${text}; this analysis finds ${engine}: check the reps in the chart.`, cls: 'analysis-note warn' };
}

function renderTiming(result, notes, counted, live3D = false) {
  const box = store.els.analysisRhythm;
  box.replaceChildren();
  const lines = [];
  const sets = result.sets || [];
  const ok = sets.filter((s) => s.ok);
  if (!ok.length) {
    lines.push(`No repetition found${result.reason ? ` (${result.reason})` : ''}.`);
    const single = sets.flatMap((s) => s.reps || []);
    if (single.length) lines.push(`${single.length} movement(s) found; their phases are listed below.`);
  } else {
    const count = ok.reduce((a, s) => a + s.count, 0);
    // with alternating sides or repeated sub-movements a cycle holds several single movements
    const singles = ok.flatMap((s) => s.inner.filter((l) => l.anchors)).reduce((a, l) => a + l.count, 0);
    lines.push(`Reps: ${count} cycles${singles ? ` (${singles} single movements)` : ''}${ok.length > 1 ? ` in ${ok.length} sets` : ''}`);
    lines.push(`Cycle period: ${fmt(result.period, 3)} s ± ${ms(result.precision)} (measurement), `
      + `${(60 / result.period).toFixed(1)} cycles/min`);
    lines.push(`95% interval of the mean cycle: ${fmt(result.ci95?.[0], 3)}–${fmt(result.ci95?.[1], 3)} s`);
    ok.forEach((s, i) => {
      const head = ok.length > 1 ? `Set ${i + 1} (${fmt(s.start)}–${fmt(s.end)} s): ${s.count} reps, ${fmt(s.period, 3)} s; ` : '';
      lines.push(`${head}variation between cycles ${fmt(100 * s.cv)}% (CV), drift ${(1000 * s.driftPerCycle).toFixed(1)} ms per cycle`);
      for (const l of s.inner) lines.push(`Inside each cycle: ${innerText(l)}`);
      for (const g of s.gaps) lines.push(`Possibly missed rep(s): ${g.missing} after ${fmt(g.t)} s`);
      const small = s.anchors.filter((_, j) => s.amplitude[j] < 0.8);
      if (small.length) lines.push(`Smaller reps (<80% of typical): at ${small.map((t) => fmt(t)).join(', ')} s`);
      const rel = s.voters.spectrumRelation;
      lines.push(`Spectral cross-check: ${rel === 'agree' ? 'agrees' : rel === 'inner' ? 'matches the inner period' : `differs (${rel})`}`);
    });
    if (result.setCycle) {
      lines.push(`Sets every ${fmt(result.setCycle.period)} s: ${fmt(result.setCycle.work)} s work, ${fmt(result.setCycle.rest)} s rest`);
    }
  }
  for (const l of lines) box.appendChild(el('div', l));
  if (counted) { const c = counterCheck(counted, result, live3D); box.appendChild(el('div', c.text, c.cls)); }
  for (const n of notes) box.appendChild(el('div', n, 'analysis-note'));
}

// How far the body is turned from the ideal view of the plane, rounded to 5° (the estimate is only about ±10–15°).
function viewText(v) {
  const sideOn = v.plane === 'side' || (v.plane !== 'front' && v.yaw >= 45);
  const off = `~${5 * Math.round(v.offset / 5)}° from ${sideOn ? 'side-on' : 'facing the camera'}`;
  if (v.angles3D) {
    return `Camera view: ${off}. Angles come from the model's 3D landmarks in the body's own plane, so the view does `
      + 'not distort them directly, but depth is estimated by the model.';
  }
  const err = fmt(v.err, v.err < 1 ? 1 : 0), how = v.calibrated ? 'calibrated' : 'average body proportions';
  if (v.corrected) {
    return `Camera view: ${off} (from body widths, ${how}); angles corrected for it, `
      + `${v.err < 0.5 ? 'leaving under 0.5°' : `leaving up to ${err}°`}.${!v.calibrated && v.err > 3 ? ' Calibrate for a more exact correction.' : ''}`;
  }
  if (v.err < 0.5) return `Camera view: ${off} (from body widths, ${how}); this adds less than 0.5° to the angles.`;
  const film = `Film from straight ${sideOn ? 'to the side' : 'in front'}${v.calibrated ? '' : ', or calibrate'}.`;
  if (v.err > 45) return `Camera view: ${off} (from body widths, ${how}): this plane cannot be measured from this view. ${film}`;
  return v.err <= QUALITY.VIEW_ERR_MAX
    ? `Camera view: ${off} (from body widths, ${how}); this can change the angles by up to ${err}°.`
    : `Camera view: ${off} (from body widths, ${how}): angles in this plane may be off by up to ${err}°. ${film}`;
}

function renderRom(rom) {
  const box = store.els.analysisStats;
  box.replaceChildren();
  if (!rom.windows.length) { box.appendChild(el('div', 'No complete cycle to measure.')); return; }
  const rows = [], still = [], poor = [];
  for (const [name, kL, kR] of GRAPH.bands) {
    const L = rom.summary[kL], R = rom.summary[kR];
    if (!rom.moving[kL] && !rom.moving[kR]) { still.push(name); continue; }
    const cell = (s, k) => {
      if (!s) return '–';
      const dim = s.seen < QUALITY.CONF_SEEN;
      if (dim && rom.moving[k]) poor.push(SHORT[k]);
      return {
        text: `${fmt(s.rom, 0)}° ±${fmt(s.pm, 0)} (${fmt(s.romQ1, 0)}–${fmt(s.romQ3, 0)}), ${fmt(s.min, 0)}°→${fmt(s.max, 0)}°`,
        cls: dim ? 'dim' : null,
      };
    };
    const sym = rom.moving[kL] && rom.moving[kR] ? `${fmt(100 * (L.rom - R.rom) / ((L.rom + R.rom) / 2), 0)}%` : '–';
    rows.push([name, cell(L, kL), cell(R, kR), sym]);
  }
  box.appendChild(table(['Joint', 'Left', 'Right', 'L–R'], rows));
  box.appendChild(el('div', 'Range per cycle: median ± random error of one cycle (95%, from keypoint jitter; systematic '
    + 'model error not included), interquartile range between cycles in brackets, from → to. L–R: difference relative '
    + 'to the mean of both sides.', 'analysis-note'));
  if (rom.view) box.appendChild(el('div', viewText(rom.view), rom.view.err > QUALITY.VIEW_ERR_MAX && !rom.view.angles3D ? 'analysis-note warn' : 'analysis-note'));
  const total = rom.windows.length, flagged = total - rom.nClean;
  const viewForAll = rom.view && !rom.view.angles3D && rom.view.err > QUALITY.VIEW_ERR_MAX ? ' The camera view above applies to all of them.' : '';
  box.appendChild(el('div', (!flagged ? `All ${total} cycles passed the quality check.`
    : rom.cleanOnly ? `${flagged} of ${total} cycles flagged in the quality check (see Reps); ranges use the ${rom.nClean} clean ones.`
      : `Only ${rom.nClean} of ${total} cycles passed the quality check (see Reps): ranges use all of them, so treat them with care.`)
    + viewForAll, flagged && !rom.cleanOnly ? 'analysis-note warn' : 'analysis-note'));
  if (poor.length) {
    box.appendChild(el('div', `Poorly seen (median keypoint score under ${QUALITY.CONF_SEEN}), less reliable: ${poor.join(', ')}`
      + `${rom.view?.yaw >= 45 ? ' (side-on, the far side is hidden)' : ''}.`, 'analysis-note'));
  }
  if (still.length) {
    box.appendChild(el('div', `Little or no movement (under ${MIN_ROM}° or within noise): ${still.join(', ')}`, 'analysis-note'));
  }
}

function qualityCell(rom, match) {
  const w = rom.windows.findIndex(match);
  if (w < 0) return '–';
  const issues = rom.quality[w];
  return issues.length ? { text: `⚠ ${issues.join('; ')}`, cls: 'quality warn' } : { text: 'OK', cls: 'quality' };
}

function renderReps(result, rom) {
  const box = store.els.analysisReps;
  box.replaceChildren();
  for (const [i, s] of (result.sets || []).entries()) {
    if (s.ok) {
      const spans = s.anchors.slice(1).map((t, j) => t - s.anchors[j]), usual = median(spans);
      const rows = s.anchors.map((t, j) => [
        String(j + 1), fmt(t, 3),
        j < spans.length && spans[j] < 1.5 * usual ? fmt(spans[j], 3) : '–',
        ms(s.anchorSigma[j]), `${fmt(100 * s.amplitude[j], 0)}%`,
        qualityCell(rom, (w) => w.set === i && w.cycle === t),
      ]);
      if ((result.sets || []).length > 1) box.appendChild(el('h4', `Set ${i + 1}`));
      box.appendChild(table(['Rep', 'Time (s)', 'Cycle (s)', 'Timing ±', 'Size', 'Quality'], rows));
    }
    if (!s.ok && s.reps?.length) {
      // without a period the movements are the measured windows, so they carry the quality check themselves
      const head = ['Movement', 'Start (s)', 'Out (s)', 'Hold (s)', 'Back (s)', 'Pause (s)', 'Quality'];
      box.appendChild(table(head, s.reps.map((r, j) => [
        String(j + 1), fmt(r.start, 2), fmt(r.out, 2), fmt(r.hold, 2), fmt(r.back, 2), fmt(r.pause, 2),
        qualityCell(rom, (w) => w.set === i && w.rep === j),
      ])));
    }
  }
  box.appendChild(el('div', 'Rep time marks the middle of its fastest movement; "Size" is relative to a typical rep. '
    + 'Quality applies to the cycle from a rep to the next (amber in the chart). The phases of every rep are under '
    + 'Tempo and key positions.', 'analysis-note'));
  box.appendChild(el('div', DISCLAIMER, 'analysis-note'));
}

// Vertical lines at the reps, shading over the sets and amber over cycles flagged in the quality check.
const repMarkers = {
  id: 'repMarkers',
  afterDatasetsDraw(c) {
    const sets = current?.result?.sets;
    if (!sets) return;
    const x = c.scales.x, area = c.chartArea, ctx = c.ctx;
    ctx.save();
    const shade = (a, b, color) => {
      const x0 = Math.max(area.left, x.getPixelForValue(a)), x1 = Math.min(area.right, x.getPixelForValue(b));
      if (x1 > x0) { ctx.fillStyle = color; ctx.fillRect(x0, area.top, x1 - x0, area.bottom - area.top); }
    };
    current.rom?.windows.forEach((w, i) => { if (current.rom.quality[i].length) shade(w.a, w.b, 'rgba(255,209,102,0.14)'); });
    for (const s of sets) {
      shade(s.start, s.end, 'rgba(110,231,243,0.05)');
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.setLineDash([3, 3]);
      for (const a of s.anchors || []) {
        const px = x.getPixelForValue(a);
        if (px < area.left || px > area.right) continue;
        ctx.beginPath(); ctx.moveTo(px, area.top); ctx.lineTo(px, area.bottom); ctx.stroke();
      }
    }
    ctx.restore();
  },
};

function renderChart(rows, rom) {
  const ctx = store.els.analysisChart?.getContext('2d');
  if (!ctx) return;
  chart?.destroy();
  // one colour per joint, left solid and right dashed; joints that barely move start hidden (click the legend)
  const datasets = GRAPH.bands.flatMap(([, kL, kR]) => [kL, kR].map((k, side) => ({
    label: FULL_NAMES[k] || k,
    data: rows.map((r) => ({ x: r.t, y: isNum(r[k]) ? r[k] : null })),
    borderColor: PAIR_COLORS[kL],
    borderDash: side ? [6, 4] : [],
    borderWidth: 1.5,
    pointRadius: 0,
    pointHoverRadius: 3,
    hidden: !(rom.moving[kL] || rom.moving[kR]),
  })));

  chart = new Chart(ctx, {
    type: 'line',
    data: { datasets },
    plugins: [repMarkers],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        decimation: { enabled: true, algorithm: 'lttb', samples: 1500 },
        zoom: {
          pan: { enabled: true, mode: 'x' },
          zoom: { wheel: { enabled: true }, pinch: { enabled: true }, mode: 'x' },
        },
        legend: { labels: { color: '#ccc' } },
        tooltip: {
          callbacks: {
            title: (items) => `Time: ${items[0].parsed.x.toFixed(2)} s`,
            label: (item) => `${item.dataset.label}: ${item.parsed.y.toFixed(1)}°`,
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          title: { display: true, text: 'Time (s)', color: '#888' },
          grid: { color: 'rgba(255,255,255,0.1)' },
          ticks: { color: '#ccc' },
        },
        y: {
          title: { display: true, text: 'Angle (°)', color: '#888' },
          grid: { color: 'rgba(255,255,255,0.1)' },
          ticks: { color: '#ccc' },
          suggestedMin: 0,
        },
      },
    },
  });
}

function downloadReport() {
  if (!current) return;
  const report = {
    format: 'pose-tracker-report/1',
    created: new Date().toISOString(),
    source: current.meta,
    notes: current.notes,
    disclaimer: DISCLAIMER,
    engineOptions: TIMING_DEFAULTS,
    timing: current.result,
    repCounter: current.counted,
    rangeOfMotion: current.rom.summary,
    quality: {
      thresholds: QUALITY,
      view: current.rom.view,
      rangeOfMotionFrom: current.rom.cleanOnly ? 'clean cycles' : 'all cycles',
      cycles: current.rom.windows.map((w, i) => ({ start: w.a, end: w.b, issues: current.rom.quality[i] })),
    },
  };
  const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '_');
  downloadFile(JSON.stringify(report, null, 2), `pose_report_${ts}.json`, 'application/json');
}
