// sw.js
// Lets the app open and count without internet (a gym basement, a weak signal): the files it loads are kept in a
// cache on the device.
// - The app's own files come from the network when it answers, so a new version shows at once; from the cache when
//   there is no network, or no answer within NETWORK_WAIT.
// - Libraries, fonts and pose models never change at their address: from the cache once they are in it.
// - Anything else (the optional cloud sign-in) is left alone.
// Nothing of the training log passes through here: it lives in the browser's own database (trainingLog.js).

const CACHE = 'pose-tracker-v1';
const LIBRARY_HOSTS = new Set([
  'cdn.jsdelivr.net', 'tfhub.dev', 'www.kaggle.com', 'storage.googleapis.com', 'fonts.googleapis.com', 'fonts.gstatic.com',
]);
const NETWORK_WAIT = 4000;   // ms

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

const ownFile = (url) => url.origin === self.location.origin;
const library = (url) => url.protocol === 'https:' && LIBRARY_HOSTS.has(url.hostname);

// a good answer is kept (copied before the page reads it)
function keep(request, response) {
  if (!response.ok) return Promise.resolve();
  const copy = response.clone();
  return caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
}

const late = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('no answer')), ms));

// the network's answer, else (no network, or no answer in time) the kept one
async function networkFirst(request, network) {
  try {
    return await Promise.race([network, late(NETWORK_WAIT)]);
  } catch {
    const kept = await caches.match(request, { ignoreVary: true });
    return kept ?? network;   // nothing kept: the network's answer or error after all
  }
}

// the kept answer, else the network's (then kept)
async function cacheFirst(event) {
  const kept = await caches.match(event.request, { ignoreVary: true });
  if (kept) return kept;
  const response = await fetch(event.request);
  event.waitUntil(keep(event.request, response));
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (ownFile(url)) {
    const network = fetch(request);
    event.waitUntil(network.then((response) => keep(request, response), () => {}));
    event.respondWith(networkFirst(request, network));
  } else if (library(url)) {
    event.respondWith(cacheFirst(event));
  }
});

// The page lists what it loaded before this worker was in charge (the very first visit): kept too, so that the next
// start works offline.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'keep' || !Array.isArray(event.data.urls)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const href of new Set(event.data.urls)) {
      let url;
      try { url = new URL(href); } catch { continue; }
      if (!ownFile(url) && !library(url)) continue;
      if (await cache.match(url.href, { ignoreVary: true })) continue;
      try {
        const response = await fetch(url.href, ownFile(url) ? {} : { mode: 'cors', credentials: 'omit' });
        if (response.ok) await cache.put(url.href, response);
      } catch { /* not reachable now: kept the next time it loads */ }
    }
  })());
});
