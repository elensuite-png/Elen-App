/* Elen Docs — service worker minimal : coque applicative hors ligne.
   - navigations : réseau d'abord, repli sur l'application mise en cache ;
   - ressources statiques (assets, polices, images, vendor) : cache d'abord ;
   - API : jamais mise en cache ici (les documents sont gérés par IndexedDB). */
const CACHE = 'elen-docs-shell-v2';
const SHELL = ['/', '/index.html', '/favicon.svg', '/img/elen-docs.png', '/vendor/paged.polyfill.min.js',
  '/fonts/satoshi-400.woff2', '/fonts/satoshi-500.woff2', '/fonts/satoshi-700.woff2',
  '/fonts/satoshi-400-italic.woff2', '/fonts/satoshi-500-italic.woff2', '/fonts/satoshi-700-italic.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url)))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          if (response.ok) caches.open(CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          return response;
        })
        .catch(async () => (await caches.match('/index.html')) || (await caches.match('/')) || Response.error())
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/img/'))) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});
