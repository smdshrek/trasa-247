// Мережа, а якщо її немає чи вона мовчить понад 3 с, то збережена копія:
// на трасі зв'язок часто слабкий.
const CACHE = 'trasa247-v5';
const SHELL = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/geo.js', 'js/data.js', 'js/field.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'data/posts.json', 'data/roads.json',
  'manifest.webmanifest', 'icon.svg',
];
const PATIENCE = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
});

// Старі версії кешу більше не потрібні.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)))),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  // no-cache: сервер щоразу підтверджує свіжість, щоб не змішалися старі й нові файли.
  const network = fetch(request, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) await (await caches.open(CACHE)).put(request, response.clone());
    return response;
  });
  // Відповідь, що запізнилася, все одно оновить кеш.
  event.waitUntil(network.catch(() => {}));

  event.respondWith(
    (async () => {
      const saved = await caches.match(request);
      if (!saved) return network;
      const timeout = new Promise((resolve) => setTimeout(resolve, PATIENCE, saved));
      return Promise.race([network.then((r) => (r.ok ? r : saved), () => saved), timeout]);
    })(),
  );
});
