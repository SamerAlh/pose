// js/wakeLock.js
// Keeps the screen on while the camera counts or a video is analyzed: a phone would otherwise turn it off after its
// timeout, mid-set. The browser lets go of the lock whenever the page is hidden (another app, screen off), so it is
// asked for again when the page is shown again. Where the browser has no Wake Lock API, or refuses (battery saver),
// nothing changes: the phone's own screen timeout applies.

let wanted = false, lock = null, asking = null;

async function acquire() {
  if (!wanted || lock || document.visibilityState !== 'visible' || !navigator.wakeLock?.request) return !!lock;
  asking ??= (async () => {
    try {
      const l = await navigator.wakeLock.request('screen');
      if (!wanted) { l.release().catch(() => {}); return; }   // stopped while asking
      lock = l;
      l.addEventListener('release', () => { if (lock === l) lock = null; });
    } catch (err) {
      console.warn('Screen wake lock refused:', err?.message ?? err);
    }
  })().finally(() => { asking = null; });
  await asking;
  return !!lock;
}

/** Keep the screen on (true) or let it turn off again (false); resolves to whether it is kept on now. */
export async function keepScreenOn(on) {
  wanted = !!on;
  if (wanted) return acquire();
  const l = lock;
  lock = null;
  if (l) await l.release().catch(() => {});
  return false;
}

/** Is the screen kept on right now? */
export const screenKeptOn = () => !!lock;

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') acquire(); });
