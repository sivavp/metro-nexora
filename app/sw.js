/* Always the newest version when online: every app file is checked with the website on each
 * open (quick "not changed" answers), and kept for brief offline moments. API calls are never cached.
 * When a new version of this file arrives it takes over at once and the open app reloads itself. */
const V = 'mn-shell-v10';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(V).then(c => c.addAll(['./', 'app.css', 'app.js', '../config.js', 'vendor/qrcode.js']).catch(() => { }))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(r, { cache: 'no-cache' }).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); } return res; }).catch(() => caches.match(r)));
});
