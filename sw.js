// Застосунок відкривається зі збереженої копії, тому слабкий зв'язок його не затримує.
// Нова версія завантажується цілком у фоні й вмикається з наступного запуску
// або кнопкою «Оновити» (сторінка тоді перезавантажується), тож старі та нові файли не змішуються.
// Назву версії рахує scripts/stamp-sw.mjs: вручну її не міняти.
const CACHE = 'trasa247-51add7ef18';
const SHELL = [
  './', 'index.html', 'privacy.html', 'css/style.css', 'js/app.js', 'js/geo.js', 'js/data.js', 'js/field.js', 'js/offline-map.js', 'js/ui.js', 'js/drive.js', 'js/voice.js', 'js/config.js', 'js/shared.js', 'js/visit.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/pmtiles.js', 'vendor/protomaps-leaflet.js', 'data/posts.json', 'data/roads.json', 'data/roads-local.json', 'data/catalog.json',
  'manifest.webmanifest', 'icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))),
  );
});

// Кнопка «Оновити» вмикає нову версію, не чекаючи, доки застосунок закриють.
self.addEventListener('message', (event) => {
  if (event.data === 'update') self.skipWaiting();
});

// Прибираємо лише свої старі версії: на тій самій адресі можуть жити інші сайти.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n.startsWith('trasa247-') && n !== CACHE).map((n) => caches.delete(n))),
    ),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      return saved ?? fetch(request);
    }),
  );
});
