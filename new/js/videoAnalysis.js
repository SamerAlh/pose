// js/videoAnalysis.js
// Frame-accurate analysis of a video file: every frame is shown, run through the pose model and recorded with its
// own presentation time (requestVideoFrameCallback), instead of sampling whatever frame happens to be on screen
// during real-time playback. Slower than real time; the rows (raw angles + confidence) feed the timing analysis.

import { store } from './store.js';
import { computeAngles } from './angles.js';
import { drawSkeleton } from './skeleton.js';
import { makeRow } from './csv.js';
import { planeAngles } from './pose.js';
import { poseQuality } from './quality.js';
import { createViewTracker, viewCorrection } from './calibration.js';
import { noteRepFrame, renderRepCounter } from './repCounterUI.js';

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/**
 * @param {File} file
 * @param {{ onProgress?: (fraction: number, frames: number) => void, range?: { start: number, end: number } }} options
 *   range: only the frames from start to end (s of the video; tools/real-pose.mjs, a part of a long video)
 * @returns {Promise<{ rows: object[], cancelled: boolean }>} rows as recorded live (csv.js makeRow): angles with the
 *   view correction, confidences, quality and keypoints
 */
export async function analyzeVideoFrames(file, { onProgress, range } = {}) {
  const { video, canvas } = store.els;
  if (!video.requestVideoFrameCallback) {
    throw new Error('this browser cannot step through video frames (no requestVideoFrameCallback)');
  }
  const job = { cancelled: false, finish: null };
  job.cancel = () => { job.cancelled = true; job.finish?.(); };
  store.videoAnalysis = job;
  const url = URL.createObjectURL(file);
  try {
    video.loop = false;
    video.onended = null;
    video.muted = true;
    video.src = url;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('this video cannot be decoded by the browser'));
    });
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    if (range) {
      await new Promise((resolve) => { video.onseeked = resolve; video.currentTime = range.start; });
      video.onseeked = null;
    }

    // Each frame is held (paused) while the model runs. If the page is busy when playback resumes, the browser can
    // present a frame and move on before our callback runs; such a gap shows as an interval clearly longer than
    // usual, so playback slows down and seeks back for the missed frame (once per gap: a video can also have
    // genuinely missing frames). Speed is restored after a run of clean frames. A watchdog keeps things moving if
    // no frame arrives (e.g. a seek that presents nothing new) and ends the analysis when frames stop coming.
    const rows = [], seen = new Set(), steps = [], viewTracker = createViewTracker();
    let finished = false, busy = false, lastT = -Infinity, retriedFor = null, rate = 0.5, clean = 0;
    let watchdog = null, stalls = 0;
    video.playbackRate = rate;
    await new Promise((resolve, reject) => {
      job.finish = () => { finished = true; clearTimeout(watchdog); video.pause(); resolve(); };
      video.onended = job.finish;
      // pausing on the next frame can interrupt a play() that has not settled yet: that AbortError is expected
      const play = () => video.play().catch((err) => { if (err?.name !== 'AbortError') reject(err); });
      const waitForFrame = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          if (finished) return;
          if (video.ended || ++stalls > 3) return job.finish();
          video.requestVideoFrameCallback(onFrame);
          play();
          waitForFrame();
        }, 3000);
      };
      const next = () => {
        if (video.ended) return job.finish();   // play() on an ended video would restart it from the beginning
        video.requestVideoFrameCallback(onFrame);
        play();
        waitForFrame();
      };
      const onFrame = async (_now, meta) => {
        if (finished || busy) return;   // one frame at a time (a watchdog retry can add a second callback)
        clearTimeout(watchdog);
        video.pause();
        const t = meta.mediaTime;
        if (range && t > range.end) return job.finish();
        if (seen.has(t)) return next();
        const usual = steps.length >= 3 ? median(steps) : NaN;
        if (t - lastT > 1.6 * usual && retriedFor !== t) {
          retriedFor = t;
          clean = 0;
          rate = Math.max(0.125, rate / 2);
          video.playbackRate = rate;
          video.requestVideoFrameCallback(onFrame);
          video.currentTime = lastT + usual;
          waitForFrame();
          return;
        }
        busy = true;
        let pose;
        try {
          const poses = await store.detector.estimatePoses(video, undefined, t * 1000);
          pose = poses?.[0] ?? null;
        } catch (err) {
          reject(err);
          return;
        } finally {
          busy = false;
        }
        if (finished) return;
        stalls = 0;
        const cal = store.calibration;
        const quality = pose ? poseQuality(pose, video.videoWidth, video.videoHeight, cal?.wFront) : null;
        const view = viewCorrection(viewTracker.update(t, pose, cal), store.planeMode || 'side', cal, quality?.size);
        let angles = null;
        if (pose) {
          angles = computeAngles(pose, view);
          if (store.useModel3D) angles = planeAngles(pose) ?? angles;
        }
        rows.push(makeRow(t, angles, pose, quality, store.useModel3D ? null : view));
        drawSkeleton(pose);
        noteRepFrame(t, angles, pose);
        renderRepCounter();
        onProgress?.(video.duration ? t / video.duration : 0, rows.length);
        seen.add(t);
        if (t > lastT) {
          if (Number.isFinite(lastT)) { steps.push(t - lastT); if (steps.length > 15) steps.shift(); }
          lastT = t;
        }
        if (++clean >= 30 && rate < 1) { rate = Math.min(1, rate * 2); video.playbackRate = rate; clean = 0; }
        next();
      };
      video.requestVideoFrameCallback(onFrame);
      play();
      waitForFrame();
    });
    rows.sort((a, b) => a.t - b.t);
    return { rows, cancelled: job.cancelled };
  } finally {
    video.onended = null;
    video.onerror = null;
    store.videoAnalysis = null;
    URL.revokeObjectURL(url);
  }
}
