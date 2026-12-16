// Пошук адрес і назва місця за координатами. Питаємо Nominatim (OpenStreetMap) від імені сервера:
// браузер не звертається до нього сам, тож IP-адреса людини йому невідома, а ми можемо дотримуватися
// його правил (https://operations.osmfoundation.org/policies/nominatim/): не частіше раза на секунду,
// з назвою застосунку в User-Agent і з кешем, щоб однакові запити не повторювалися.
// Тексту запитів і координат не записуємо ніде: кеш лише в пам'яті й живе добу.

const DEFAULT_URL = 'https://nominatim.openstreetmap.org';
const AGENT = 'Trasa247/1.0 (https://trasa247.online)';
const GAP = 1100; // мс між запитами до Nominatim
const QUEUE = 6; // скільки запитів може чекати; решті відповідаємо «зайнято»
const TTL = 24 * 3600 * 1000;
const CACHE = 800;
const LANGS = ['uk', 'en'];

// Скорочення, які в OpenStreetMap записані повністю («вулиця Шевченка»), а люди пишуть «вул. Шевченка 5».
const ABBREVIATIONS = /(^|[\s,])(вул|просп|пр-т|пров|бульв|б-р|пл|буд|смт|ул|пер|д)(\.|(?=[\s,]|$))|(^|[\s,])(м|с)\.|(^|[\s,])№/giu;

// Приводить запис людини до вигляду, який Nominatim розуміє краще: без скорочень, зайвих пробілів і ком.
export function cleanQuery(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[“”«»"]/g, ' ')
    .replace(ABBREVIATIONS, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/(,\s*)+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+/, '')
    .trim()
    .slice(0, 120);
}

// Район пошуку: квадрат навколо наближеного (до 0,1°) місця. Лише віддає перевагу ближчим, не обмежує.
const round = (n) => Math.round(n * 10) / 10;
const viewbox = (near) => (near ? `${round(near.lon - 1.5)},${round(near.lat + 1)},${round(near.lon + 1.5)},${round(near.lat - 1)}` : '');

const SETTLEMENT = ['city', 'town', 'village', 'hamlet', 'isolated_dwelling', 'suburb', 'neighbourhood', 'quarter', 'city_district'];
// Наскільки наближати карту до результату.
const ZOOM = { house: 18, poi: 17, street: 16, city: 12, town: 13, village: 14, hamlet: 15, suburb: 14, region: 9 };

const first = (...values) => values.find((v) => typeof v === 'string' && v.trim())?.trim() ?? '';
const unique = (list) => list.filter((value, index) => value && list.indexOf(value) === index);

// Назва населеного пункту з адреси.
const townOf = (a) => first(a.city, a.town, a.village, a.hamlet, a.municipality, a.suburb);

// Привести відповідь Nominatim до {title, detail, lat, lon, kind, zoom}. null, коли відповідь нічого не варта.
export function shape(item) {
  const lat = Number(item?.lat);
  const lon = Number(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const a = item.address ?? {};
  const town = townOf(a);
  const road = first(a.road, a.pedestrian, a.footway, a.path, a.cycleway, a.square);
  const district = first(a.county, a.state_district);
  const region = first(a.state);
  const kind = item.addresstype ?? item.type ?? '';
  let title;
  let detail;
  let type;
  if (a.house_number && road) {
    type = 'house';
    title = `${road}, ${a.house_number}`;
    detail = unique([town, district, region]);
  } else if (item.category === 'highway' || (road && !SETTLEMENT.includes(kind) && kind !== 'state' && kind !== 'county' && kind !== 'district')) {
    type = 'street';
    title = road || first(item.name);
    detail = unique([town, district, region]);
  } else if (SETTLEMENT.includes(kind) || ['city', 'town', 'village', 'hamlet'].includes(item.type)) {
    type = SETTLEMENT.includes(kind) ? (['suburb', 'neighbourhood', 'quarter', 'city_district'].includes(kind) ? 'suburb' : kind) : item.type;
    title = first(item.name, town);
    detail = unique([town, district, region]);
  } else if (['state', 'county', 'district', 'region', 'municipality'].includes(kind)) {
    type = 'region';
    title = first(item.name);
    detail = unique([title === region ? '' : region]);
  } else {
    type = 'poi';
    title = first(item.name, road);
    detail = unique([a.house_number && road ? `${road}, ${a.house_number}` : road, town, region]);
  }
  if (!title) return null;
  return {
    title,
    detail: detail.filter((part) => part && part !== title).join(', '),
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    kind: type,
    zoom: ZOOM[type] ?? 14,
  };
}

// Однакові за назвою й місцем (містом, областю) результати лишаємо один раз: Nominatim часто дає той самий номер двічі.
export function dedupe(list) {
  const seen = new Set();
  return list.filter((entry) => {
    const key = `${entry.title}|${entry.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export class Busy extends Error {}

// Окремий екземпляр: у ньому черга, кеш і лічильник часу. fetchImpl і now підміняються в тестах.
export function makeGeocoder({ fetchImpl = (...args) => fetch(...args), base = DEFAULT_URL, now = () => Date.now(), pause = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const cache = new Map();
  let tail = Promise.resolve();
  let waiting = 0;
  let last = 0;

  const remember = (key, value) => {
    cache.delete(key);
    cache.set(key, { value, at: now() });
    if (cache.size > CACHE) cache.delete(cache.keys().next().value);
  };

  // Запити до Nominatim йдуть по черзі з інтервалом.
  function ask(path) {
    if (waiting >= QUEUE) return Promise.reject(new Busy('Сервіс адрес зайнятий.'));
    waiting++;
    const run = tail.then(async () => {
      const wait = last + GAP - now();
      if (wait > 0) await pause(wait);
      last = now();
      const response = await fetchImpl(`${base}${path}`, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`Nominatim: ${response.status}`);
      return response.json();
    });
    tail = run.catch(() => {}).then(() => {
      waiting--;
    });
    return run;
  }

  async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL) return hit.value;
    const value = await load();
    remember(key, value);
    return value;
  }

  return {
    // Пошук за текстом: до 7 результатів. near: {lat, lon} наближеного місця людини (необов'язково).
    search: (text, { near = null, lang = 'uk' } = {}) => {
      const q = cleanQuery(text);
      if (q.length < 3) return Promise.resolve([]);
      const language = LANGS.includes(lang) ? lang : 'uk';
      const box = viewbox(near);
      const key = `s|${language}|${box}|${q.toLowerCase()}`;
      return cached(key, async () => {
        const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', 'accept-language': language, countrycodes: 'ua', limit: '8', dedupe: '1' });
        if (box) params.set('viewbox', box);
        const list = await ask(`/search?${params}`);
        return dedupe((Array.isArray(list) ? list : []).map(shape).filter(Boolean)).slice(0, 7);
      });
    },
    // Що в цій точці: адреса або найближча вулиця й населений пункт. null, коли нічого немає.
    reverse: ({ lat, lon }, { lang = 'uk' } = {}) => {
      const language = LANGS.includes(lang) ? lang : 'uk';
      const key = `r|${language}|${lat.toFixed(5)}|${lon.toFixed(5)}`;
      return cached(key, async () => {
        const params = new URLSearchParams({ lat: lat.toFixed(5), lon: lon.toFixed(5), format: 'jsonv2', zoom: '18', addressdetails: '1', 'accept-language': language });
        const item = await ask(`/reverse?${params}`);
        if (!item || item.error) return null;
        const place = shape(item);
        return place && { ...place, town: townOf(item.address ?? {}) };
      });
    },
  };
}
