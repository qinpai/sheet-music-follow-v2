const VERSION = '20261212v18';
const SAMPLE_VERSION = '20261211v16';
const CACHE_NAME = 'smf2-' + VERSION;
const scope = new URL(self.registration.scope);
const index = new URL('index.html', scope).href;
const versioned = path => path + '?v=' + VERSION;
const sampleVersioned = path => path + '?v=' + SAMPLE_VERSION;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll([
    index, ...['audio.js', 'player.js', 'keyboard.js', 'pitch.js', 'quiz.js'].map(versioned),
    'bravura-subset.otf', 'data/pieces.json', 'data/notes.json', 'data/keys.json',
    sampleVersioned('samples/piano.json'), sampleVersioned('samples/jennifer.json'),
  ])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith('smf2-') && name !== CACHE_NAME)
    .map(name => caches.delete(name)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || request.headers.has('Range') ||
      url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  const isIndex = path === '' || path === 'index.html';
  const cacheFirst = path === 'bravura-subset.otf' || /^(samples|data)\/[^/]+\.json$/.test(path);
  if (!cacheFirst && !isIndex && !path.endsWith('.js')) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    const key = isIndex ? index : request;
    if (cacheFirst) {
      const hit = await cache?.match(key);
      if (hit) return hit;
    }
    try {
      const response = await fetch(request, cacheFirst ? undefined : { cache: 'no-cache' });
      if (cache && response.status === 200) {
        event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
      }
      return response;
    } catch (error) {
      const hit = await cache?.match(key);
      if (hit) return hit;
      throw error;
    }
  })());
});
