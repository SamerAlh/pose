// js/light.js
// How bright the camera's picture is, measured directly: the frame drawn into a tiny canvas (32 × 32) and its pixels'
// mean luma (Rec. 601, 0 = black, 1 = white), at most once a second. The camera coach (cameraCoach.js) uses it to say
// "More light" only when the picture really is dark: low keypoint scores alone can also come from motion blur,
// clothing, something in the way or a busy background, and the coach does not claim a cause it cannot know.
// A 32 × 32 read once a second costs well under a millisecond, on a phone too.

export const LIGHT_SIZE = 32;

/** A meter: measure(source, t) returns { t, mean } (the last reading, taken anew once `every` seconds have passed),
 *  or null when the frame cannot be read (no frame yet, a tainted source). */
export function createLightMeter({ size = LIGHT_SIZE, every = 1 } = {}) {
  let ctx = null, lastT = -Infinity, last = null;
  function context() {
    if (ctx) return ctx;
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size)
      : Object.assign(document.createElement('canvas'), { width: size, height: size });
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    return ctx;
  }
  return {
    measure(source, t) {
      if (t >= lastT && t - lastT < every) return last;
      lastT = t;
      try {
        if (!(source?.videoWidth ?? source?.width)) return last;
        const c = context();
        c.drawImage(source, 0, 0, size, size);
        last = { t, mean: meanLuma(c.getImageData(0, 0, size, size).data) };
      } catch {
        last = null;
      }
      return last;
    },
    reset() { lastT = -Infinity; last = null; },
  };
}

/** The mean luma (0–1) of RGBA pixels. */
export function meanLuma(rgba) {
  let sum = 0;
  const n = rgba.length >> 2;
  for (let i = 0; i < rgba.length; i += 4) sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return n ? sum / (255 * n) : NaN;
}
