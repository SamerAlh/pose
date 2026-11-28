// js/frameClock.js
// True frame timestamps from requestVideoFrameCallback, when the browser supports it: the media time of each
// frame for video files, the capture time for cameras. Without it, callers keep their own clock.
import { store } from './store.js';

export function trackFrames(video) {
  store.frameMeta = null;
  if (!video?.requestVideoFrameCallback) return false;
  const token = {};
  store.frameClockToken = token;   // a newer call (or stopFrameTracking) ends this chain
  const onFrame = (now, meta) => {
    if (store.frameClockToken !== token) return;
    store.frameMeta = { ...meta, now };
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
  return true;
}

export function stopFrameTracking() {
  store.frameClockToken = null;
  store.frameMeta = null;
}

/** Identifier of the frame on screen (changes once per new frame), or null when frames are not tracked. */
export function frameId() {
  return store.frameMeta?.presentedFrames ?? null;
}

/**
 * Time (s) of the frame on screen: media time for files, capture time for cameras (relative to store.startTime,
 * like the rest of the camera timeline). Returns `fallback` when frames are not tracked.
 */
export function frameTime(fallback) {
  const m = store.frameMeta;
  if (!m) return fallback;
  if (!store.isCamera) return m.mediaTime;
  const tc = m.captureTime ?? m.expectedDisplayTime ?? m.now;
  return (tc - (store.startTime ?? 0)) / 1000;
}
