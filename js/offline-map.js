// Офлайн-карта: лежить на сервері частинами (scripts/split-map.mjs), зберігається
// на пристрої й читається звідти. Назва сховища не починається з «trasa247-»,
// щоб оновлення застосунку його не стерло.
import { t, lang } from './i18n.js';

const STORE = 'trasa247map';
const INDEX = new URL('../data/map/index.json', import.meta.url).href;
const partUrl = (i) => new URL(`part-${String(i).padStart(2, '0')}.bin`, INDEX).href;
const stored = (url) => caches.match(url, { cacheName: STORE });

async function request(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(response.status);
  return response;
}

export async function savedMap() {
  const description = await stored(INDEX);
  if (!description) return null;
  const { parts, size } = await description.json();
  const blobs = [];
  for (let i = 0; i < parts; i++) {
    const part = await stored(partUrl(i));
    if (!part) return null;
    blobs.push(await part.blob());
  }
  const map = new Blob(blobs);
  return map.size === size ? map : null;
}

// Розмір карти на сервері в байтах; null, якщо її там немає або немає зв'язку.
export const mapSize = () =>
  request(INDEX)
    .then((response) => response.json())
    .then(({ size }) => size)
    .catch(() => null);

export async function downloadMap(onProgress) {
  // Просимо браузер не стирати файл, коли бракуватиме місця.
  await navigator.storage?.persist?.();
  const description = await (await request(INDEX)).json();
  await removeMap();
  const cache = await caches.open(STORE);
  let done = 0;
  try {
    for (let i = 0; i < description.parts; i++) {
      const reader = (await request(partUrl(i))).body.getReader();
      const chunks = [];
      for (;;) {
        const { value, done: finished } = await reader.read();
        if (finished) break;
        chunks.push(value);
        done += value.length;
        onProgress(Math.min(100, Math.floor((done / description.size) * 100)));
      }
      await cache.put(partUrl(i), new Response(new Blob(chunks)));
    }
    if (done !== description.size) throw new Error(t('map.incomplete'));
    // Опис пишемо останнім: без нього недокачана карта не вважається збереженою.
    await cache.put(INDEX, new Response(JSON.stringify(description)));
  } catch (error) {
    await removeMap();
    throw error;
  }
}

export const removeMap = () => caches.delete(STORE);

// Бібліотеки читання карти (понад 160 КБ) потрібні лише тим, хто завантажив офлайн-карту,
// тому вантажимо їх у мить першого використання, а не з кожною сторінкою.
const script = (src) =>
  new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = new URL(src, import.meta.url).href;
    element.onload = resolve;
    element.onerror = () => reject(new Error(src));
    document.head.append(element);
  });
let libraries;
const loadLibraries = () => {
  libraries ??= script('../vendor/pmtiles.js')
    .then(() => script('../vendor/protomaps-leaflet.js'))
    .catch((error) => {
      libraries = undefined;
      throw error;
    });
  return libraries;
};

export async function mapLayer(blob) {
  await loadLibraries();
  return protomapsL.leafletLayer({
    url: new pmtiles.PMTiles(new pmtiles.FileSource(new File([blob], 'map.pmtiles'))),
    flavor: 'light',
    lang: lang(),
    maxDataZoom: 12,
    pane: 'offline',
  });
}
