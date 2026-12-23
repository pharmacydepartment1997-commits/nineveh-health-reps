/* Service Worker — Nineveh Health Institution Reps Portal PWA */
const CACHE_NAME = 'nh-reps-20261223-100617';
const SCOPE_URL = new URL('./', self.location.href);
const NETWORK_FIRST = ['./', './index.html', './app.js', './reps-config.json'];
const STATIC_FILES = ['./manifest.json', './assets/icon-192.png', './assets/icon-512.png', './assets/logo.svg'];

const NF_PATHS = new Set(NETWORK_FIRST.map((p) => new URL(p, SCOPE_URL).pathname));
const ST_PATHS = new Set(STATIC_FILES.map((p) => new URL(p, SCOPE_URL).pathname));
const INDEX_PATH = new URL('./index.html', SCOPE_URL).pathname;
const PRECACHE = ['./', './index.html', './app.js'].concat(STATIC_FILES).map((p) => new URL(p, SCOPE_URL).pathname);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('nh-reps-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) {
    event.respondWith(fetch(req));
    return;
  }
  const isNav = req.mode === 'navigate' && url.pathname.startsWith(SCOPE_URL.pathname);
  if (NF_PATHS.has(url.pathname) || isNav) {
    event.respondWith(
      fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          const key = isNav ? INDEX_PATH : url.pathname;
          caches.open(CACHE_NAME).then((c) => c.put(key, copy)).catch(() => {});
        }
        return resp;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((cached) => (
        cached || (isNav ? caches.match(INDEX_PATH, { ignoreSearch: true }) : undefined)
      )))
    );
    return;
  }
  if (ST_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        const net = fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(url.pathname, copy)).catch(() => {});
          }
          return resp;
        }).catch(() => cached);
        return cached || net;
      })
    );
  }
});
