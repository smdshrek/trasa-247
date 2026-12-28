// Пошук адрес і назва місця за координатами. Питаємо Nominatim і Photon (дані OpenStreetMap) від імені сервера:
// браузер не звертається до нього сам, тож IP-адреса людини йому невідома, а ми можемо дотримуватися
// його правил (https://operations.osmfoundation.org/policies/nominatim/): не частіше раза на секунду,
// з назвою застосунку в User-Agent і з кешем, щоб однакові запити не повторювалися.
// Тексту запитів і координат не записуємо ніде: кеш лише в пам'яті й живе добу.

import { isRussian, latin, localFeature, localItem, localName } from './names.js';

const DEFAULT_URL = 'https://nominatim.openstreetmap.org';
// Photon доповнює останнє слово під час набору, чого Nominatim не вміє. Дані ті самі, з OpenStreetMap.
const PHOTON_URL = 'https://photon.komoot.io';
const PHOTON_GAP = 500;
const AGENT = 'Trasa247/1.0 (https://trasa247.online)';
const GAP = 1100; // мс між запитами до Nominatim
const QUEUE = 6; // скільки запитів може чекати; решті відповідаємо «зайнято»
const TTL = 24 * 3600 * 1000;
const CACHE = 800;
const LANGS = ['uk', 'en'];

// Скорочення, які люди пишуть замість «вулиця», «провулок», «площа» тощо. Розгортаємо їх у повні слова,
// як вони записані в OpenStreetMap: так провулок не сплутається з вулицею, а Photon, який скорочень не знає, їх розуміє.
const TYPES = {
  вул: 'вулиця', ул: 'вулиця', пров: 'провулок', пер: 'провулок', просп: 'проспект', 'пр-т': 'проспект', 'пр-кт': 'проспект',
  бульв: 'бульвар', 'б-р': 'бульвар', пл: 'площа', наб: 'набережна', туп: 'тупик', узв: 'узвіз', ал: 'алея', ш: 'шосе',
};
// Дуже короткі скорочення («ш», «ал») розпізнаємо лише з крапкою, щоб не чіпати звичайні слова.
const NEEDS_DOT = new Set(['ш', 'ал']);
// Слова без користі для пошуку («буд.», «смт», «м.», «с.», «№»).
const NOISE = /(^|[\s,])(буд|смт|д)(\.|(?=[\s,]|$))|(^|[\s,])(м|с)\.|(^|[\s,])№/giu;
const SHORT = new RegExp(`(^|[\\s,])(${Object.keys(TYPES).join('|')})(\\.|(?=[\\s,]|$))`, 'giu');

// Приводить запис людини до вигляду, який Nominatim і Photon розуміють краще: скорочення розгорнуті,
// зайві слова, пробіли й коми прибрані.
export function cleanQuery(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[“”«»"]/g, ' ')
    .replace(SHORT, (match, before, word, dot) => (dot === '.' || !NEEDS_DOT.has(word.toLowerCase()) ? `${before} ${TYPES[word.toLowerCase()]} ` : match))
    .replace(NOISE, ' ')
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
const ZOOM = { house: 18, poi: 17, square: 17, street: 16, city: 12, town: 13, village: 14, hamlet: 15, suburb: 14, region: 9 };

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
    type = item.type === 'square' || item.addresstype === 'square' ? 'square' : 'street';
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

// Відповідь Photon (GeoJSON-об'єкт) у той самий вигляд. Лише Україна: рамка запиту захоплює й сусідів.
export function shapePhoton(feature) {
  const p = feature?.properties ?? {};
  const [lon, lat] = feature?.geometry?.coordinates ?? [];
  if (p.countrycode !== 'UA' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const town = first(p.city, p.town, p.village, p.locality, p.district);
  const region = first(p.state);
  const county = first(p.county);
  const key = p.osm_key;
  const value = p.osm_value;
  let type;
  let title;
  let detail;
  if (p.housenumber && (p.street || p.name)) {
    // Будинок, а також заклад за цією адресою: показуємо адресу, назву закладу не виносимо.
    type = 'house';
    title = `${first(p.street, p.name)}, ${p.housenumber}`;
    detail = unique([town, county, region]);
  } else if (key === 'place' && SETTLEMENT.includes(value)) {
    type = ['suburb', 'neighbourhood', 'quarter', 'city_district'].includes(value) ? 'suburb' : value;
    title = first(p.name);
    detail = unique([town, county, region]);
  } else if (key === 'highway' || (key === 'place' && value === 'square')) {
    type = value === 'square' ? 'square' : 'street';
    title = first(p.name);
    detail = unique([town, county, region]);
  } else if (key === 'boundary' || (key === 'place' && ['state', 'county', 'district', 'region', 'municipality'].includes(value))) {
    type = 'region';
    title = first(p.name);
    detail = unique([region]);
  } else {
    type = 'poi';
    title = first(p.name);
    detail = unique([p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ''}` : '', town, region]);
  }
  if (!title) return null;
  return { title, detail: detail.filter((part) => part && part !== title).join(', '), lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, kind: type, zoom: ZOOM[type] ?? 14 };
}

// Найближчий будинок шукаємо в цьому радіусі: людина на дорозі, а будинки стоять осторонь.
const HOUSE_RADIUS = 200; // м
const HOUSE_WAIT = 4000; // мс: довше адресу не затримуємо, показуємо саму вулицю

const metersBetween = (a, b) => Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
// «вулиця Наукова» і «Наукова вулиця» це та сама вулиця.
const sameStreet = (name) => String(name ?? '').normalize('NFC').toLowerCase().replace(/[’ʼ`]/g, "'").split(/\s+/).filter(Boolean).sort().join(' ');

// Найближчий будинок із номером серед відповідей Photon. Спершу на вулиці, де стоїть людина (street),
// і лише коли на ній у радіусі нічого немає, на будь-якій іншій. streets: усі відомі назви своєї вулиці. {street, number, meters, same} або null.
export function nearestHouse(features, point, streets = []) {
  const own = streets.filter(Boolean).map(sameStreet);
  const houses = (Array.isArray(features) ? features : [])
    .map((feature) => {
      const p = feature?.properties ?? {};
      const [lon, lat] = feature?.geometry?.coordinates ?? [];
      if (p.countrycode !== 'UA' || !p.street || !p.housenumber || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return { street: p.street, number: String(p.housenumber), meters: Math.round(metersBetween(point, { lat, lon })), same: own.includes(sameStreet(p.street)) };
    })
    .filter((house) => house && house.meters <= HOUSE_RADIUS && (house.same || !isRussian(house.street)))
    .sort((a, b) => b.same - a.same || a.meters - b.meters);
  return houses[0] ?? null;
}

// Відповідь або null, коли сервіс не встиг чи відмовив.
function within(promise, ms) {
  let timer;
  const late = new Promise((done) => {
    timer = setTimeout(done, ms, null);
  });
  return Promise.race([promise.catch(() => null), late]).finally(() => clearTimeout(timer));
}

export class Busy extends Error {}

// Окремий екземпляр: у ньому черги, кеш і лічильник часу. fetchImpl і now підміняються в тестах.
export function makeGeocoder({ fetchImpl = (...args) => fetch(...args), base = DEFAULT_URL, photon = PHOTON_URL, now = () => Date.now(), pause = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const cache = new Map();

  const remember = (key, value) => {
    cache.delete(key);
    cache.set(key, { value, at: now() });
    if (cache.size > CACHE) cache.delete(cache.keys().next().value);
  };

  // Черга до одного сервісу: запити йдуть по одному з інтервалом gap.
  function queue(host, gap) {
    let tail = Promise.resolve();
    let waiting = 0;
    let last = 0;
    return (path) => {
      if (waiting >= QUEUE) return Promise.reject(new Busy('Сервіс адрес зайнятий.'));
      waiting++;
      const run = tail.then(async () => {
        const wait = last + gap - now();
        if (wait > 0) await pause(wait);
        last = now();
        const response = await fetchImpl(`${host}${path}`, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error(`Сервіс адрес: ${response.status}`);
        return response.json();
      });
      tail = run.catch(() => {}).then(() => {
        waiting--;
      });
      return run;
    };
  }
  const ask = queue(base, GAP);
  const askPhoton = queue(photon, PHOTON_GAP);

  async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL) return hit.value;
    // Неповну відповідь (load викликав partial) не запам'ятовуємо.
    let whole = true;
    const value = await load(() => (whole = false));
    if (whole) remember(key, value);
    return value;
  }

  const languageOf = (lang) => (LANGS.includes(lang) ? lang : 'uk');

  // Результати Nominatim мовою людини. Адреси, для яких відома лише російська назва вулиці, пропускаємо.
  const shapeAll = (list, language) =>
    (Array.isArray(list) ? list : [])
      .map((raw) => localItem(raw, language))
      .filter(({ foreign }) => !foreign)
      .map(({ item }) => shape(item))
      .filter(Boolean);

  // Photon знає лише місцеву назву (у Криму часто російську). Українську для таких результатів питаємо в Nominatim.
  async function shapeFeatures(features, language) {
    const list = (Array.isArray(features) ? features : []).filter((f) => f?.properties?.countrycode === 'UA').map((f) => ({ ...localFeature(f, language), id: `${f.properties.osm_type}${f.properties.osm_id}` }));
    const ids = unique(list.filter(({ foreign, id }) => foreign && /^[NWR]\d+$/.test(id)).map(({ id }) => id));
    if (!ids.length) return { items: list.filter(({ foreign }) => !foreign).map(({ feature }) => shapePhoton(feature)), full: true };
    const params = new URLSearchParams({ osm_ids: ids.join(','), format: 'jsonv2', addressdetails: '1', namedetails: '1', 'accept-language': language });
    const found = await within(ask(`/lookup?${params}`), HOUSE_WAIT);
    const byId = new Map((Array.isArray(found) ? found : []).map((raw) => [`${String(raw.osm_type).charAt(0).toUpperCase()}${raw.osm_id}`, raw]));
    return { items: list.map(({ foreign, feature, id }) => (foreign ? shapeAll([byId.get(id)].filter(Boolean), language)[0] : shapePhoton(feature))), full: !!found };
  }

  // Пошук за текстом: до 7 результатів. near: {lat, lon} наближеного місця людини (необов'язково).
  const search = (text, { near = null, lang = 'uk' } = {}) => {
    const q = cleanQuery(text);
    if (q.length < 3) return Promise.resolve([]);
    const language = languageOf(lang);
    const box = viewbox(near);
    const key = `s|${language}|${box}|${q.toLowerCase()}`;
    return cached(key, async () => {
      const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', 'accept-language': language, countrycodes: 'ua', limit: '8', dedupe: '1', namedetails: '1' });
      if (box) params.set('viewbox', box);
      const list = await ask(`/search?${params}`);
      return dedupe(shapeAll(list, language)).slice(0, 7);
    });
  };

  return {
    search,
    // Підказки під час набору: Photon доповнює останнє слово («Київ Хрещат» знаходить Хрещатик).
    // Коли Photon не відповів, питаємо Nominatim: без доповнення слова, але з адресою.
    suggest: (text, { near = null, lang = 'uk' } = {}) => {
      const q = cleanQuery(text);
      if (q.length < 3) return Promise.resolve([]);
      const language = languageOf(lang);
      const key = `g|${language}|${near ? `${round(near.lat)},${round(near.lon)}` : ''}|${q.toLowerCase()}`;
      return cached(key, async (partial) => {
        const params = new URLSearchParams({ q, limit: '12', bbox: '22,44,41,53' });
        if (language === 'en') params.set('lang', 'en');
        if (near) {
          params.set('lat', String(round(near.lat)));
          params.set('lon', String(round(near.lon)));
        }
        try {
          const data = await askPhoton(`/api/?${params}`);
          const { items, full } = await shapeFeatures(data?.features, language);
          if (!full) partial();
          return dedupe(items.filter(Boolean)).slice(0, 7);
        } catch (error) {
          if (error instanceof Busy) throw error;
          return search(text, { near, lang });
        }
      });
    },
    // Що в цій точці: адреса або найближча вулиця й населений пункт. null, коли нічого немає.
    // Коли в самій точці номера немає (людина на дорозі), додаємо найближчий будинок: nearest {title, meters}.
    reverse: async ({ lat, lon }, { lang = 'uk' } = {}) => {
      const language = languageOf(lang);
      const key = `r|${language}|${lat.toFixed(5)}|${lon.toFixed(5)}`;
      const at = { lat: lat.toFixed(5), lon: lon.toFixed(5) };
      const lookup = (zoom) => ask(`/reverse?${new URLSearchParams({ ...at, format: 'jsonv2', zoom, addressdetails: '1', namedetails: '1', 'accept-language': language })}`);
      const hit = cache.get(key);
      if (hit && now() - hit.at < TTL) return hit.value;

      const raw = await lookup('18');
      const { item, foreign } = localItem(raw, language);
      const a = item.address;
      const town = townOf(a);
      const around = unique([town, first(a.county, a.state_district), first(a.state)]);
      let place = raw && !raw.error ? shape(item) : null;
      // Придатної назви вулиці немає: поки знаємо лише населений пункт.
      if (raw && !raw.error && foreign) place = { lat: Number(raw.lat), lon: Number(raw.lon), title: around[0] ?? '', detail: around.slice(1).join(', '), kind: 'town', zoom: ZOOM.town };
      if (!place) {
        remember(key, null);
        return null;
      }
      const result = { ...place, town };
      if (!foreign && (place.kind === 'house' || a.house_number)) {
        remember(key, result);
        return result;
      }
      // Найближчим об'єктом міг бути кіоск із сусідньої вулиці, тож саму вулицю питаємо окремо (zoom 17).
      const [road, houses] = await Promise.all([
        raw.category === 'highway' ? raw : within(lookup('17'), HOUSE_WAIT),
        within(askPhoton(`/reverse?${new URLSearchParams({ ...at, layer: 'house', radius: String(HOUSE_RADIUS / 1000), limit: '50' })}`), HOUSE_WAIT),
      ]);
      const own = localItem(road, language);
      const street = road?.category === 'highway' && !own.foreign ? shape(own.item) : null;
      if (street) Object.assign(result, street, { town: townOf(own.item.address) || town });
      // Photon називає вулиці місцевою мовою, тому порівнюємо з усіма назвами вулиці, а показуємо мовою людини.
      const names = road?.namedetails ?? {};
      const known = street ? [names.name, names['name:uk'], names['name:ru'], street.title] : foreign ? [] : [first(a.road)].filter(Boolean);
      const house = nearestHouse(houses?.features, { lat, lon }, known);
      if (house) {
        const title = `${house.same ? first(street?.title, a.road) : localName(house.street, language)}, ${language === 'en' ? latin(house.number) : house.number}`;
        // Своєї вулиці не знаємо: беремо ту, на якій стоїть найближчий будинок.
        if (house.same || !known.length) Object.assign(result, { title, kind: 'house', zoom: ZOOM.house }, !known.length && { detail: around.join(', ') });
        result.nearest = { title, meters: house.meters };
      }
      if (!result.title) return null;
      // Неповну відповідь (сервіс не встиг) не запам'ятовуємо: наступного разу спробуємо знову.
      if (road && houses) remember(key, result);
      return result;
    },
  };
}
