// Offline support: keeps a copy of the app files on the phone.
// Bump VERSION whenever app files change so phones pick up the update.
const VERSION = 'bw-v10';
const ASSETS = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'db.js',
  'importer.js',
  'verses.js',
  'checker.js',
  'thoughts.js',
  'themes.js',
  'export.js',
  'memorize.js',
  'books.js',
  'bsb.json',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's short-term cache, so an update never
  // saves an old copy of a file.
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(ASSETS.map(a => new Request(a, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cache first (instant + offline), then refresh the cache in the background.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // One cache entry per file, ignoring ?query parts, so a background refresh
  // always replaces the copy that gets served next time.
  const url = new URL(req.url);
  const key = req.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.origin + url.pathname;
  e.respondWith(
    caches.open(VERSION).then(async cache => {
      const cached = await cache.match(key);
      const fresh = fetch(req, { cache: 'no-cache' }).then(res => {
        if (res.ok) cache.put(key, res.clone());
        return res;
      }).catch(() => null);
      if (cached) { e.waitUntil(fresh); return cached; }
      return (await fresh) || new Response('Offline', { status: 503 });
    })
  );
});
