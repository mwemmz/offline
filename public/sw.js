// Cache the app so it opens with no network. Bump the version when files change.
const CACHE = 'offline-pay-v5';
const FILES = ['/', '/app.js', '/protocol.js', '/market.js', '/catalog.js', '/store.js', '/style.css', '/icon.svg',
  '/manifest.webmanifest', '/vendor/qrcode.js', '/vendor/jsqr.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
