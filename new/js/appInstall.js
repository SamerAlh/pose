// js/appInstall.js
// The app as an app: installed from the browser (an icon on the home screen, its own full window), and usable
// offline once it has been opened online and the camera started (the worker in sw.js keeps its files and the pose
// model on the device).

import { toast } from './toast.js';

const DECLINED_KEY = 'poseTracker.installDeclined';
const DECLINED_DAYS = 30;   // after "no thanks", the button waits under ⋯ More this long

function declinedRecently() {
  try { return Date.now() - Number(localStorage.getItem(DECLINED_KEY) || 0) < DECLINED_DAYS * 864e5; } catch { return false; }
}

// next to Start, or (declined lately) with the other buttons under ⋯ More
function place(btn) {
  const later = declinedRecently();
  btn.classList.toggle('main-action', !later);
  btn.classList.toggle('more', later);
}

export function initAppInstall() {
  registerWorker();
  const btn = document.getElementById('installBtn');
  let offer = null;
  // the browser can install the app: our button instead of its banner
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e;
    if (!btn) return;
    place(btn);
    btn.hidden = false;
  });
  btn?.addEventListener('click', async () => {
    if (!offer) return;
    const asked = offer;
    offer = null;
    btn.hidden = true;
    asked.prompt();
    let outcome = 'dismissed';
    try { ({ outcome } = await asked.userChoice); } catch { /* closed */ }
    if (outcome === 'dismissed') {
      try { localStorage.setItem(DECLINED_KEY, String(Date.now())); } catch { /* asked again next time */ }
    }
  });
  window.addEventListener('appinstalled', () => {
    if (btn) btn.hidden = true;
    toast('Installed: open Pose Tracker from your home screen', 'ok', 5000);
  });
}

function registerWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('./sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => keepLoaded(reg))
    .catch((err) => console.warn('Offline use unavailable:', err?.message ?? err));
}

/**
 * Ask the worker to keep everything this page has loaded so far: what loaded before the worker was in charge (the
 * first visit), and the pose model once it is loaded.
 */
export async function keepLoaded(reg = null) {
  try {
    reg ??= await navigator.serviceWorker?.getRegistration();
    const urls = [location.href.split('#')[0], new URL('./', location.href).href,
      ...performance.getEntriesByType('resource').map((e) => e.name)];
    reg?.active?.postMessage({ type: 'keep', urls });
  } catch { /* no worker: online use only */ }
}
