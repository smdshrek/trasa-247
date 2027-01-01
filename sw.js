// Застосунок відкривається зі збереженої копії, тому слабкий зв'язок його не затримує.
// Нова версія завантажується цілком у фоні й вмикається з наступного запуску
// або кнопкою «Оновити» (сторінка тоді перезавантажується), тож старі та нові файли не змішуються.
// Назву версії рахує scripts/stamp-sw.mjs: вручну її не міняти.
const CACHE = 'trasa247-cf05f385aa';
const SHELL = [
  './', 'index.html', 'privacy.html', 'css/style.css', 'css/privacy.css', 'js/app.js', 'js/own-map.js', 'js/result.js', 'js/estimate.js', 'js/section.js', 'js/gaps.js', 'js/gaps-map.js', 'js/saved.js', 'js/locate.js', 'js/search.js', 'js/geocode.js', 'js/mark.js', 'js/menu.js', 'js/geo.js', 'js/data.js', 'js/field.js', 'js/offline-map.js', 'js/ui.js', 'js/drive.js', 'js/sos.js', 'js/voice.js', 'js/install.js', 'js/moved.js', 'js/config.js', 'js/shared.js', 'js/visit.js', 'js/errors.js', 'js/photo.js', 'js/photo-store.js', 'js/shortcut.js', 'js/fuel.js', 'js/objects.js', 'js/alerts.js', 'js/signs.js', 'js/drive-add.js', 'js/prefs.js', 'js/i18n.js', 'js/lang/uk.js', 'js/lang/en.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/pmtiles.js', 'vendor/protomaps-leaflet.js',
  'manifest.webmanifest', 'icon.svg',
];
// Дані доріг великі й міняються рідко, тому лежать окремо: нова версія застосунку
// завантажує лише ті файли, що змінилися. Відбитки вписує stamp-sw.mjs.
const DATA_CACHE = 'trasa247data';
const DATA = {
  'data/posts.json': '395617925b',
  'data/roads.json': '62d8123cf6',
  'data/roads-local.json': '519c2d560c',
  'data/catalog.json': 'be3a4d9b07',
  'data/guess.json': '7286d5b89d',
  'data/places.json': '780cbb2f2e',
  'data/fuel.json': '343a63ad28',
  'data/signs.json': '5b21b80b2b',
  'data/objects.json': '98ba349eb3',
};
const dataKey = (path) => new URL(`${path}?v=${DATA[path]}`, self.location).href;
const fresh = (url) => new Request(new URL(url, self.location), { cache: 'reload' });

async function saveData() {
  const cache = await caches.open(DATA_CACHE);
  await Promise.all(Object.keys(DATA).map(async (path) => {
    if (await cache.match(dataKey(path))) return;
    const response = await fetch(fresh(path));
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    await cache.put(dataKey(path), response);
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([caches.open(CACHE).then((cache) => cache.addAll(SHELL.map(fresh))), saveData()]));
});

// Кнопка «Оновити» вмикає нову версію, не чекаючи, доки застосунок закриють.
self.addEventListener('message', (event) => {
  if (event.data === 'update') self.skipWaiting();
});

// Прибираємо лише свої старі версії: на тій самій адресі можуть жити інші сайти.
async function cleanUp() {
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith('trasa247-') && n !== CACHE).map((n) => caches.delete(n)));
  const cache = await caches.open(DATA_CACHE);
  const wanted = new Set(Object.keys(DATA).map(dataKey));
  await Promise.all((await cache.keys()).filter((request) => !wanted.has(request.url)).map((request) => cache.delete(request)));
}

self.addEventListener('activate', (event) => event.waitUntil(cleanUp()));

async function dataResponse(path, request) {
  const cache = await caches.open(DATA_CACHE);
  const saved = await cache.match(dataKey(path));
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) await cache.put(dataKey(path), response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const data = Object.keys(DATA).find((path) => new URL(path, self.location).pathname === url.pathname);
  if (data) return event.respondWith(dataResponse(data, request));
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      return saved ?? fetch(request);
    }),
  );
});
