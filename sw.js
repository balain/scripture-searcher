// Keeps the reader working without a network. The server fills in the versions and the file
// list. `version` changes whenever an app file or the Bible database changes, so a new release
// installs a new worker, which replaces the saved app files. `chaptersVersion` changes only with
// the Scripture data or the chapter format, so chapters saved for offline reading outlast releases.
const version = '__VERSION__';
const chaptersVersion = '__CHAPTERS_VERSION__';
const appFiles = __APP_FILES__;
const appCache = 'app-' + version;
const chapterCache = 'chapters-' + chaptersVersion;
// Chapters and interlinear lines hold every translation, so one cached copy serves any selection.
const cachedData = /^\/api\/(?:chapters|interlinear)\//;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(appCache).then((cache) => cache.addAll(appFiles)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name !== appCache && name !== chapterCache)
      .map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  // A full disk must not stop the reader from showing the chapter it just fetched.
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') {
    // Every lookup URL opens the same page.
    event.respondWith(caches.match('/', { cacheName: appCache }).then((cached) => cached ?? fetch(request)));
  } else if (appFiles.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: appCache }).then((cached) => cached ?? fetch(request)));
  } else if (cachedData.test(url.pathname)) {
    event.respondWith(cacheFirst(request, chapterCache));
  }
  // Search, word details, cross-references and Session Notes always use the network.
});
