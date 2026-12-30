const V = 'mijn-jaar-1';
const F = ['./', 'index.html', 'style.css', 'app.js', 'ui.js', 'player.js', 'overlay.js', 'db.js', 'mp4.js', 'worker.js', 'handleiding.html', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.oninstall = e => { self.skipWaiting(); e.waitUntil(caches.open(V).then(c => c.addAll(F.map(f => new Request(f, { cache: 'reload' }))))); };
self.onactivate = e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => clients.claim()));
self.onfetch = e => { if (e.request.method === 'GET' && e.request.url.startsWith(self.registration.scope)) e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request))); };
