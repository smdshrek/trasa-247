// Стовпчики та геометрія доріг із локальних файлів (див. scripts/).
import { haversine, distanceToLine } from './geo.js';
import { readSaved } from './field.js';

const LATIN = { M: 'М', H: 'Н', P: 'Р', T: 'Т', O: 'О', C: 'С' };

// «m06», «М 06», «т1012» → «М-06», «Т-10-12». Повертає null, якщо це не номер траси.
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
  if (digits.length > 2) return null;
  return `${letter}-${digits.padStart(2, '0')}`;
}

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
        throw new Error('Не вдалося завантажити дані застосунку.');
      });
    return promise;
  };
}

// Рамка лінії дає змогу швидко відкинути далекі.
function boxed(line) {
  const lats = line.map((p) => p.lat), lons = line.map((p) => p.lon);
  return { line, south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
}

const basePosts = loader('../data/posts.json', (data) => data.posts);
// Записані в дорозі стовпчики враховуються нарівні з тими, що з OpenStreetMap.
const allPosts = async () => [
  ...(await basePosts()),
  ...readSaved().map(({ lat, lon, km, ref }) => ({ lat, lon, km, ref, own: true })),
];
const allRoads = loader('../data/roads.json', (data) =>
  new Map(Object.entries(data.roads).map(([ref, lines]) => [ref, lines.map((l) => boxed(unpackLine(l)))])),
);

// Чи може лінія проходити ближче ніж за radius метрів від точки.
function near(box, { lat, lon }, radius) {
  const dLat = radius / 111000;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return lat > box.south - dLat && lat < box.north + dLat && lon > box.west - dLon && lon < box.east + dLon;
}

export const postsOnRoad = async (ref) => (await allPosts()).filter((p) => p.ref === ref);

// Найближчий по прямій стовпчик із номером траси: відповідь, коли дороги поруч немає.
export async function nearestPost(position, radius = 10000) {
  let best = null;
  for (const post of await allPosts()) {
    const meters = haversine(position, post);
    if (post.ref && meters <= radius && (!best || meters < best.meters)) best = { ...post, meters };
  }
  return best;
}

// Номер траси, що проходить не далі radius метрів від точки (найближча), або null.
export async function roadAt(position, radius = 150) {
  let best = null, closest = radius;
  for (const [ref, boxes] of await allRoads()) {
    for (const box of boxes) {
      if (!near(box, position, radius)) continue;
      const meters = distanceToLine(position, box.line);
      if (meters <= closest) [best, closest] = [ref, meters];
    }
  }
  return best;
}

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
