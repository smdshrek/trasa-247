// Стовпчики та геометрія доріг із локальних файлів (див. scripts/).
import { haversine, distanceToLine } from './geo.js';
import { readSaved } from './field.js';
import { sharedPosts } from './shared.js';
import { t } from './i18n.js';

const LATIN = { M: 'М', H: 'Н', P: 'Р', T: 'Т', O: 'О', C: 'С' };

// «m06», «М 06», «т1012», «м1001» → «М-06», «Т-10-12», «М-10-01». Повертає null, якщо це не номер траси.
export function normalizeRef(input) {
  const s = String(input).toUpperCase().replace(/[^0-9A-ZА-ЯІЇЄҐ]/g, '');
  const match = s.match(/^([МНРТОСMHPTOC])(\d+)$/);
  if (!match) return null;
  const letter = LATIN[match[1]] ?? match[1];
  const digits = match[2];
  if (letter === 'Т' || letter === 'О' || letter === 'С') {
    if (digits.length !== 4 && digits.length !== 6) return null;
    return `${letter}-${digits.match(/\d\d/g).join('-')}`;
  }
  // Чотири цифри: відгалуження державної дороги, як-от Львівська кільцева М-10-01.
  if (digits.length === 4) return `${letter}-${digits.slice(0, 2)}-${digits.slice(2)}`;
  if (digits.length > 2) return null;
  return `${letter}-${digits.padStart(2, '0')}`;
}

// Набране людиною: англійською номери пишуть ще й як N-11, R-05, S-01-01 (Н, Р, С).
// Окремо від normalizeRef, бо той розбирає й теги OpenStreetMap для даних.
const SPELLED = { N: 'Н', R: 'Р', S: 'С' };
export const typedRef = (input) => normalizeRef(String(input).trim().replace(/^[nrs]/i, (c) => SPELLED[c.toUpperCase()]));

// Посилання на кілометр: …/#M-06/500.3. Номер латиницею, щоб у повідомленні не було %D0%9C.
const TO_LATIN = Object.fromEntries(Object.entries(LATIN).map(([latin, own]) => [own, latin]));
export const roadHash = (ref) => `#${ref.replace(/[МНРТОС]/g, (c) => TO_LATIN[c])}`;
export const kmHash = (ref, km) => `${roadHash(ref)}/${Math.round(km * 10) / 10}`;

// …/#M-06 без кілометра показує всю трасу (так ведуть сторінки з roads/).
export function readRoadHash(hash) {
  let text;
  try {
    text = decodeURIComponent(hash);
  } catch {
    return null;
  }
  return /^#[^/=&]{2,12}$/.test(text) ? normalizeRef(text.slice(1)) : null;
}

// Траса й кілометр з такого посилання, або null, якщо це щось інше.
export function readKmHash(hash) {
  let text;
  try {
    text = decodeURIComponent(hash);
  } catch {
    return null;
  }
  const match = /^#([^/=&]{2,12})\/(\d{1,4}(?:[.,]\d+)?)$/.exec(text);
  if (!match) return null;
  const ref = normalizeRef(match[1]);
  const km = parseFloat(match[2].replace(',', '.'));
  return ref && km <= 2000 ? { ref, km } : null;
}

// Точка на карті для того, хто отримав повідомлення без застосунку.
export const mapUrl = ({ lat, lon }) => `https://maps.google.com/?q=${lat.toFixed(5)},${lon.toFixed(5)}`;

// Українські номери з тегу ref на кшталт «E40;М-06».
export const roadRefs = (tag = '') => tag.split(';').map((part) => normalizeRef(part.trim())).filter(Boolean);
export const roadRef = (tag) => roadRefs(tag)[0] ?? null;

export function toPost(el) {
  // Залізничні кілометри та знаки населених пунктів не є дорожніми стовпчиками.
  if (el.tags?.railway || el.tags?.traffic_sign === 'city_limit') return null;
  const km = parseFloat(String(el.tags?.distance ?? '').replace(',', '.'));
  if (!Number.isFinite(km) || km < 0) return null;
  return { lat: el.lat, lon: el.lon, km, ref: roadRef(el.tags.ref) };
}

// Лінія у файлі: цілі числа (градуси × 1e5), перша точка повна, далі різниці.
export function packLine(line) {
  const out = [];
  let lat = 0, lon = 0;
  for (const p of line) {
    const y = Math.round(p.lat * 1e5), x = Math.round(p.lon * 1e5);
    out.push(y - lat, x - lon);
    [lat, lon] = [y, x];
  }
  return out;
}

export function unpackLine(packed) {
  const line = [];
  let lat = 0, lon = 0;
  for (let i = 0; i < packed.length; i += 2) {
    lat += packed[i];
    lon += packed[i + 1];
    line.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return line;
}

// Файл читається один раз; після невдачі спробуємо знову.
function loader(path, parse) {
  let promise;
  return () => {
    promise ??= fetch(new URL(path, import.meta.url))
      .then((response) => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
      })
      .then(parse)
      .catch(() => {
        promise = undefined;
        throw new Error(t('data.failed'));
      });
    return promise;
  };
}

// Рамка лінії дає змогу швидко відкинути далекі.
function boxed(line) {
  // Простий цикл: його вдесятеро швидше за Math.min(...масив), а на довгій лінії той ще й переповнює стек.
  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity;
  for (const { lat, lon } of line) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
  }
  return { line, south, north, west, east };
}

const basePosts = loader('../data/posts.json', (data) => data.posts);
// Записані в дорозі та спільні стовпчики враховуються нарівні з тими, що з OpenStreetMap.
async function allPosts() {
  const same = (a, b) => a.ref === b.ref && a.km === b.km && haversine(a, b) < 200;
  const own = readSaved().map(({ lat, lon, km, ref }) => ({ lat, lon, km, ref, own: true }));
  // Спільний стовпчик, який уже є серед своїх (зокрема власний надісланий), удруге не беремо,
  // а той самий з OpenStreetMap поступається записаному людьми на місці.
  const shared = sharedPosts().filter((s) => !own.some((p) => same(p, s)));
  const base = (await basePosts()).filter((p) => !shared.some((s) => same(s, p)));
  return [...base, ...own, ...shared];
}
const roadFile = (path) =>
  loader(path, (data) =>
    new Map(Object.entries(data.roads).map(([ref, lines]) => [ref, lines.map((l) => boxed(unpackLine(l)))])),
  );
const stateRoads = roadFile('../data/roads.json');
const localRoads = roadFile('../data/roads-local.json');

// Без файлу місцевих доріг застосунок працює далі з державними.
let roads;
function allRoads() {
  roads ??= Promise.all([stateRoads(), localRoads().catch(() => new Map())])
    .then(([main, local]) => new Map([...local, ...main]))
    .catch((error) => {
      roads = undefined;
      throw error;
    });
  return roads;
}

// Початок траси (точка нульового кілометра): звідти рахуються орієнтовні стовпчики. Без файлу їх просто не буде.
const allStarts = loader('../data/guess.json', (data) => data.roads);
export const roadStart = async (ref) => {
  const [lat, lon] = (await allStarts().catch(() => ({})))[ref] ?? [];
  return lat === undefined ? null : { lat, lon };
};

// Назви трас. Без них список працює й далі, лише з номерами.
const allNames = loader('../data/catalog.json', (data) => data.names);

// Чи може лінія проходити ближче ніж за radius метрів від точки.
function near(box, { lat, lon }, radius) {
  const dLat = radius / 111000;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return lat > box.south - dLat && lat < box.north + dLat && lon > box.west - dLon && lon < box.east + dLon;
}

export const postsOnRoad = async (ref) => (await allPosts()).filter((p) => p.ref === ref);

// Порядок категорій: міжнародні, національні, регіональні, територіальні, обласні, районні.
const CATEGORIES = 'МНРТОС';
const byNumber = (a, b) =>
  CATEGORIES.indexOf(a.ref[0]) - CATEGORIES.indexOf(b.ref[0]) || a.ref.localeCompare(b.ref, 'uk');

// Головніша траса: вища категорія, а в межах державних основна раніше за відгалуження (М-11 перед М-10-01).
const branch = ({ ref }) => Number('МНР'.includes(ref[0]) && ref.length > 4);
const byImportance = (a, b) =>
  CATEGORIES.indexOf(a.ref[0]) - CATEGORIES.indexOf(b.ref[0]) || branch(a) - branch(b) || byNumber(a, b);

// Список трас, які знає застосунок, із кількістю стовпчиків на кожній.
export async function roadCatalog() {
  const [roads, posts, names] = await Promise.all([allRoads(), allPosts(), allNames().catch(() => ({}))]);
  const list = new Map([...roads.keys()].map((ref) => [ref, { ref, posts: 0, from: null, to: null }]));
  for (const { ref, km } of posts) {
    if (!ref) continue;
    const road = list.get(ref) ?? { ref, posts: 0, from: null, to: null };
    road.posts++;
    road.from = road.from === null ? km : Math.min(road.from, km);
    road.to = road.to === null ? km : Math.max(road.to, km);
    list.set(ref, road);
  }
  for (const road of list.values()) road.name = names[road.ref];
  return [...list.values()].sort(byNumber);
}

// Назви місцевих доріг в OpenStreetMap часто записані як попало («А\д Мукачеве - Львів) - Діброва»).
// Такі назви не показуємо в пошуку за назвою, але за номером траса знаходиться.
const opens = (name) => (name.match(/\(/g) ?? []).length;
const closes = (name) => (name.match(/\)/g) ?? []).length;
export const messyName = (name) => /[\\/"]/.test(name) || opens(name) !== closes(name);

// Наскільки назва підходить до запиту: 0 — запит стоїть на початку чи в кінці («Львів – Краковець»),
// 1 — на початку одного з пунктів, 2 — на початку слова, 3 — десь усередині чи в дужках.
function nameRank(name, text) {
  const main = name.replace(/\([^)]*\)/g, ' ').toLowerCase();
  const stops = main.split(/\s+[–—-]\s*|\s*[–—-]\s+/).map((s) => s.trim()).filter(Boolean);
  if (stops.length && (stops[0].startsWith(text) || stops[stops.length - 1].startsWith(text))) return 0;
  if (stops.some((s) => s.startsWith(text))) return 1;
  if (main.split(/[^0-9a-zа-яіїєґ’']+/).some((w) => w.startsWith(text))) return 2;
  return 3;
}

// Пошук за номером («м6», «m-06», «т10») або за частиною назви. Спершу номери, далі назви:
// ті, де запит стоїть на початку траси, раніше за ті, де він десь у дужках.
export function searchRoads(catalog, query) {
  const text = query.trim().toLowerCase();
  if (!text) return catalog;
  const compact = text.replace(/[^0-9a-zа-яіїєґ]/g, '').replace(/^[mhptocnrs]/, (c) => (LATIN[c.toUpperCase()] ?? SPELLED[c.toUpperCase()]).toLowerCase());
  const byRef = [];
  const byName = [];
  for (const road of catalog) {
    const full = road.ref.replaceAll('-', '').toLowerCase();
    // У відгалуження скорочуємо лише номер основної траси, інакше «м10» знаходило б і М-01-01.
    const short = (branch(road) ? full.slice(0, 3) : full).replace(/^(\D)0/, '$1');
    if (full.startsWith(compact) || short.startsWith(compact)) byRef.push(road);
    else if (road.name?.toLowerCase().includes(text) && !('ОС'.includes(road.ref[0]) && messyName(road.name))) {
      byName.push({ road, rank: nameRank(road.name, text) });
    }
  }
  // Сортування стале: у межах однакового ступеня лишається порядок каталогу (державні раніше за місцеві).
  return [...byRef, ...byName.sort((a, b) => a.rank - b.rank).map(({ road }) => road)];
}

// Населені пункти для пошуку: назви з data/places.json (їх береться з доріг державного значення),
// без дублікатів за назвою. Файл вантажимо лише коли людина шукає за назвою.
const CAPITALS = { Київ: [50.4501, 30.5234], Кропивницький: [48.5079, 32.2623] };
const allPlaces = loader('../data/places.json', ({ roads }) => {
  const found = new Map(Object.entries(CAPITALS).map(([name, [lat, lon]]) => [name, { name, lat, lon, town: true, ref: null }]));
  for (const [ref, list] of Object.entries(roads)) {
    for (const [name, town, lat, lon] of list) {
      if (lat === undefined) continue;
      const old = found.get(name);
      // Однойменних сіл багато: лишаємо місто чи селище, а з сіл перше.
      if (!old || (town && !old.town)) found.set(name, { name, lat, lon, town: !!town, ref });
    }
  }
  return [...found.values()];
});

// Пункти, назва яких починається із запиту: міста й селища першими.
export async function searchPlaces(query, limit = 4) {
  const text = query.trim().toLowerCase();
  if (text.length < 2 || /\d/.test(text) || typedRef(text)) return [];
  const places = await allPlaces().catch(() => []);
  return places
    .filter((place) => place.name.toLowerCase().startsWith(text))
    .sort((a, b) => Number(b.town) - Number(a.town) || a.name.length - b.name.length || a.name.localeCompare(b.name, 'uk'))
    .slice(0, limit);
}

// Дороги в межах рамки карти. Здалеку лише головні, щоб лінії не злилися.
export async function roadsInView({ south, west, north, east }, zoom) {
  const letters = zoom >= 10 ? CATEGORIES : zoom >= 8 ? 'МНРТ' : 'МН';
  const found = [];
  // Здалеку місцевих доріг (3,5 МБ) не показуємо, тож без них файл не читаємо й не розбираємо.
  for (const [ref, boxes] of await (zoom >= 10 ? allRoads() : stateRoads())) {
    if (!letters.includes(ref[0])) continue;
    const lines = boxes
      .filter((b) => b.south <= north && b.north >= south && b.west <= east && b.east >= west)
      .map((b) => b.line);
    if (lines.length) found.push({ ref, lines });
  }
  return found;
}

// Уся геометрія траси.
export const roadLines = async (ref) => ((await allRoads()).get(ref) ?? []).map((box) => box.line);

// Дороги державного значення з відомими стовпчиками, для карти прогалин. length: км, якщо пораховані заздалегідь.
export async function gapRoads() {
  const [roads, posts, starts, names] = await Promise.all([stateRoads(), allPosts(), allStarts().catch(() => ({})), allNames().catch(() => ({}))]);
  const known = Map.groupBy ? Map.groupBy(posts, (p) => p.ref) : posts.reduce((map, p) => map.set(p.ref, [...(map.get(p.ref) ?? []), p]), new Map());
  return [...roads]
    .filter(([ref]) => 'МНРТ'.includes(ref[0]))
    .map(([ref, boxes]) => ({ ref, name: names[ref], lines: boxes.map((box) => box.line), posts: known.get(ref) ?? [], length: starts[ref]?.[2] }));
}

// Найближчий по прямій стовпчик із номером траси: відповідь, коли дороги поруч немає.
export async function nearestPost(position, radius = 10000) {
  let best = null;
  for (const post of await allPosts()) {
    const meters = haversine(position, post);
    if (post.ref && meters <= radius && (!best || meters < best.meters)) best = { ...post, meters };
  }
  return best;
}

// Траси, що проходять не далі radius метрів від точки. Бувають спільні ділянки й перехрестя,
// тому беремо всі однаково близькі (різниця до same метрів), вищі за категорією першими.
export async function roadsAt(position, radius = 150, same = 20) {
  const found = [];
  for (const [ref, boxes] of await allRoads()) {
    for (const box of boxes) {
      if (!near(box, position, radius)) continue;
      const meters = distanceToLine(position, box.line);
      if (meters <= radius) found.push({ ref, meters });
    }
  }
  const closest = Math.min(...found.map((road) => road.meters));
  return [...new Set(found.filter((road) => road.meters <= closest + same).sort(byImportance).map((road) => road.ref))];
}

// Головна з трас біля точки, або null.
export const roadAt = async (position) => (await roadsAt(position))[0] ?? null;

// Геометрія траси навколо точки.
export async function roadAround(position, ref, radius = 30000) {
  const boxes = (await allRoads()).get(ref) ?? [];
  return boxes.filter((box) => near(box, position, radius)).map((box) => box.line);
}

// Геометрія та відомі стовпчики поблизу. Стовпчик без номера теж беремо:
// чи стоїть він на цій дорозі, перевірить прив'язка до геометрії.
export async function surroundings(position, ref, radius = 30000) {
  const ways = await roadAround(position, ref, radius);
  const posts = (await allPosts()).filter(
    (p) => (!p.ref || p.ref === ref) && haversine(position, p) <= radius,
  );
  return { ways, posts };
}
