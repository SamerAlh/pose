// js/videoAnalysis.js
// Frame-accurate analysis of a video file: every frame is shown, run through the pose model and recorded with its
// own presentation time (requestVideoFrameCallback), instead of sampling whatever frame happens to be on screen
// during real-time playback. Slower than real time; the rows (raw angles + confidence) feed the timing analysis.
// Coverage: the frames analysed against the frames the file holds. For MP4 / MOV the file's own frame table
// (videoFrames.js) gives every frame's time: a frame skipped while playing is sought and analysed afterwards (a
// second pass), and the share is exact. Other files (WebM) give no frame count, and the browser gives neither a count
// nor a frame rate: the share is estimated from the frames' times (the usual step between frames; every longer gap
// is probed by seeking into it, and a gap with no frame in it is the file's own, as in a variable-frame-rate video).
// A seek that lands on the frame already shown presents nothing (no frame callback): the gap is then known empty
// once the seek is done. The watchdog ends the analysis ("stalled", reported as incomplete) only when neither a frame
// comes nor the video moves on for 12 s: a long stretch without frames in a variable-frame-rate file is no stall.
// Measured (Dec 2026, headless Chrome; the frames each file really holds counted from its container):
//   10 Mendeley clips (15 fps H.264, 4589 frames): 100%, no frame twice, no time going back (as before);
//   a variable-frame-rate MP4 (a Mendeley clip retimed to 15, 7.5 and 5–15 fps; 466 frames): 100% with the frame
//   table, and 466 of 466 estimated without it (without the empty-gap check: 64%, a false alarm);
//   MediaRecorder files with frames dropped (WebM 67, fragmented MP4 146 frames): 100% estimated;
//   a 30 fps WebM instruction clip (1579 frames): 1579 of 1579.

import { store } from './store.js';
import { computeAngles } from './angles.js';
import { drawSkeleton } from './skeleton.js';
import { makeRow } from './csv.js';
import { planeAngles, counterAngles, unflip } from './pose.js';
import { poseQuality } from './quality.js';
import { createViewTracker, viewCorrection } from './calibration.js';
import { noteRepFrame, renderRepCounter } from './repCounterUI.js';
import { videoFrameTable, missingFrames, coverageOf } from './videoFrames.js';

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/**
 * @param {File} file
 * @param {{ onProgress?: (fraction: number, frames: number) => void, range?: { start: number, end: number } }} options
 *   range: only the frames from start to end (s of the video; tools/real-pose.mjs, a part of a long video)
 * @returns {Promise<{ rows: object[], cancelled: boolean, coverage: object }>} rows as recorded live (csv.js makeRow):
 *   angles with the view correction, confidences, quality and keypoints; coverage: see coverageOf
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
  const table = await videoFrameTable(file);   // MP4 / MOV: every frame's time; else null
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
    let finished = false, busy = false, lastT = -Infinity, retriedFrom = null, rate = 0.5, clean = 0;
    let watchdog = null, stalls = 0, ended = null, outOfOrder = 0;
    const own = [];   // gaps probed by seeking into them and found empty: the file's own [from, to]
    let probing = null;   // a seek into a gap under way: { from (the frame before it), got (a frame came) }
    const ownGap = () => {
      if (!own.some((g) => g[0] === lastT)) own.push([lastT, NaN]);
      rate = 1;   // through the empty gap at normal speed (slow playback was for frames skipped, not for none)
      video.playbackRate = rate;
    };
    const startT = range?.start ?? 0, endT = range?.end ?? Infinity;
    // the analysis of one frame at time t (fed to the live counter only in time order)
    const analyse = async (t, live) => {
      busy = true;
      let pose;
      try {
        const poses = await store.detector.estimatePoses(video, undefined, t * 1000);
        pose = poses?.[0] ?? null;
        await unflip(pose, store.detector);
      } finally {
        busy = false;
      }
      const cal = store.calibration;
      const quality = pose ? poseQuality(pose, video.videoWidth, video.videoHeight, cal?.wFront) : null;
      const view = viewCorrection(live ? viewTracker.update(t, pose, cal) : viewTracker.update(lastT, null, cal), store.planeMode || 'side', cal, quality?.size);
      let angles = null;
      if (pose) {
        angles = computeAngles(pose, view);
        if (store.useModel3D) angles = planeAngles(pose) ?? angles;
      }
      rows.push(makeRow(t, angles, pose, quality, store.useModel3D ? null : view));
      seen.add(t);
      drawSkeleton(pose);
      if (live) {
        noteRepFrame(t, pose ? counterAngles(pose, angles) : null, pose);
        renderRepCounter();
      }
    };
    // the next frame the file holds after time a (MP4 frame table), or null
    const nextInTable = (a) => {
      if (!table) return null;
      let lo = 0, hi = table.times.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (table.times[mid] <= a + 1e-4) lo = mid + 1; else hi = mid; }
      return lo < table.times.length ? table.times[lo] : null;
    };
    video.playbackRate = rate;
    await new Promise((resolve, reject) => {
      job.finish = (why = 'cancelled') => { if (finished) return; ended = why; finished = true; clearTimeout(watchdog); video.pause(); resolve(); };
      video.onended = () => job.finish('end');
      // pausing on the next frame can interrupt a play() that has not settled yet: that AbortError is expected
      const play = () => video.play().catch((err) => { if (err?.name !== 'AbortError') reject(err); });
      let shownAt = -1;   // the video's time at the last check: still moving means a long gap without frames
      const waitForFrame = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          if (finished) return;
          if (video.ended) return job.finish('end');
          // a variable-frame-rate file can hold no frame for many seconds while the video plays on: not a stall
          const moving = !video.paused && video.currentTime > shownAt + 0.01;
          shownAt = video.currentTime;
          if (moving) stalls = 0;
          else if (++stalls > 3) return job.finish('stalled');   // no frame and no progress for 12 s: incomplete
          video.requestVideoFrameCallback(onFrame);
          play();
          waitForFrame();
        }, 3000);
      };
      const next = () => {
        if (video.ended) return job.finish('end');   // play() on an ended video would restart it from the beginning
        video.requestVideoFrameCallback(onFrame);
        play();
        waitForFrame();
      };
      const onFrame = async (_now, meta) => {
        if (finished || busy) return;   // one frame at a time (a watchdog retry can add a second callback)
        clearTimeout(watchdog);
        video.pause();
        const t = meta.mediaTime;
        if (t > endT) return job.finish('range');
        if (probing) probing.got = true;
        if (seen.has(t)) {
          // a seek into a gap brought back the frame before it: no frame there, the gap is the file's own
          if (retriedFrom === lastT && t === lastT) ownGap();
          return next();
        }
        // A frame skipped while playing: seek back for it, once per gap (from the same last frame). With the file's
        // frame table, the frame expected next is known; else a gap clearly longer than usual is probed.
        const usual = steps.length >= 3 ? median(steps) : NaN, want = nextInTable(lastT);
        const gap = Number.isFinite(lastT) && (want != null ? t > want + 1e-3 : t - lastT > 1.6 * usual);
        if (gap && retriedFrom !== lastT && t > lastT) {
          retriedFrom = lastT;
          clean = 0;
          rate = Math.max(0.125, rate / 2);
          video.playbackRate = rate;
          video.requestVideoFrameCallback(onFrame);
          // inside the missing frame's time (a seek shows the frame whose time is at or before the target)
          video.currentTime = want != null ? want + 0.25 * ((nextInTable(want) ?? want + usual) - want || 0.01) : lastT + 1.25 * usual;
          // A seek that lands on the frame already shown presents nothing new, and no frame callback comes: once the
          // seek is done and nothing came, the gap holds no frame (the file's own, as in a variable frame rate)
          probing = { from: lastT, got: false };
          const probe = probing;
          video.addEventListener('seeked', () => setTimeout(() => {
            if (probing !== probe || probe.got || finished || busy) return;
            probing = null;
            ownGap();
            next();
          }, 250), { once: true });
          waitForFrame();
          return;
        }
        probing = null;
        // the gap probed and nothing found in it: the file's own
        if (gap && retriedFrom === lastT) ownGap();
        const own0 = own.find((g) => g[0] === lastT && !(g[1] >= 0));
        if (own0) own0[1] = t;
        // a frame older than the last one (a seek that landed early): analysed, but the live count only goes forward
        const live = t > lastT;
        if (!live) outOfOrder++;
        try {
          await analyse(t, live);
        } catch (err) {
          reject(err);
          return;
        }
        if (finished) return;
        stalls = 0;
        onProgress?.(video.duration > 0 && Number.isFinite(video.duration) ? t / video.duration : 0, rows.length);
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
    // Second pass (MP4 / MOV): each frame of the file's table not analysed while playing is sought and analysed.
    // Not fed to the live count (it has moved on); the analysis view counts again on all rows.
    let recovered = 0, unreachable = 0;
    if (table && !job.cancelled) {
      const missing = missingFrames(table, rows.map((r) => r.t), startT, Math.min(endT, ended === 'end' || ended === 'range' ? Infinity : endT));
      for (let i = 0; i < missing.length && !job.cancelled; i++) {
        const ft = missing[i], after = nextInTable(ft) ?? ft + 1 / table.fps;
        const t = await seekFrame(video, ft + 0.25 * (after - ft));
        if (t != null && Math.abs(t - ft) < 0.25 * (after - ft) && !seen.has(t)) {
          await analyse(t, false);
          recovered++;
        } else unreachable++;
        onProgress?.(1, rows.length);
      }
    }
    rows.sort((a, b) => a.t - b.t);
    const coverage = coverageOf(rows.map((r) => r.t), {
      table, startT, endT, duration: video.duration, ended: job.cancelled ? 'cancelled' : ended, own, outOfOrder, recovered, unreachable,
    });
    return { rows, cancelled: job.cancelled, coverage };
  } finally {
    video.onended = null;
    video.onerror = null;
    store.videoAnalysis = null;
    URL.revokeObjectURL(url);
  }
}

// seek the paused video to time s and wait for the frame it shows: its media time, or null (none within 3 s)
function seekFrame(video, s) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => end(null), 3000);
    video.requestVideoFrameCallback((_now, meta) => end(meta.mediaTime));
    video.currentTime = s;
  });
}
