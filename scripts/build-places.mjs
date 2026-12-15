// Населені пункти вздовж доріг державного значення для сторінок трас: data/places.json.
// Запуск (після build-roads.mjs): node scripts/build-places.mjs [папка для проміжних відповідей]
import { pathToFileURL } from 'node:url';
import { buildGraph, distancesFrom } from '../js/geo.js';
import { unpackLine } from '../js/data.js';
import { request, readData, writeData, sorted } from './roads-lib.mjs';

// На якій відстані від дороги пункт ще вважаємо «вздовж траси»: центр міста далі від неї, ніж центр села,
// а великі міста траси оминають по кільцевих, далеко від центра.
const RADIUS = { city: 6000, town: 2500, village: 1000 };
export const radius = ({ kind, people = 0 }) => (kind === 'city' && people > 700000 ? 14000 : kind === 'city' && people > 200000 ? 9000 : RADIUS[kind]);

const flat = (p, lat0) => [p.lon * 111320 * Math.cos((lat0 * Math.PI) / 180), p.lat * 110540];

// Відстань від точки до відрізка дороги в метрах і частка відрізка, де вона найближча.
function toSegment(p, a, b) {
  const [px, py] = flat(p, p.lat), [ax, ay] = flat(a, p.lat), [bx, by] = flat(b, p.lat);
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return { t, meters: Math.hypot(px - ax - t * dx, py - ay - t * dy) };
}

const farthest = (dist) => [...dist].reduce((best, next) => (next[1] > best[1] ? next : best))[0];
const sweep = (graph, node) => distancesFrom(graph, [{ a: node, b: node, t: 0, len: 0 }]).dist;

// Розірвана дорога складається з частин. Для кожної: вузли з відстанню від одного її кінця.
function parts(graph) {
  const found = [];
  const seen = new Set();
  for (const node of graph.points.keys()) {
    if (seen.has(node)) continue;
    const end = farthest(sweep(graph, node));
    const dist = sweep(graph, end);
    for (const k of dist.keys()) seen.add(k);
    found.push({ from: end, to: farthest(dist), dist });
  }
  return found;
}

// Біля пунктів, не далі цього від дороги, запам'ятовуємо точку траси: за нею рахують кілометр.
const BESIDE = 3000;
const five = (v) => Math.round(v * 1e5) / 1e5;

// Пункти біля дороги по порядку вздовж неї: [[назва, 1 для міста чи селища, інакше 0, широта, довгота], ...].
// Широти й довготи немає в пунктів, які траса оминає далеко.
// Напрямок беремо з кілометрів на стовпчиках, а без них: від першого пункту в назві траси.
export function settlementsAlong(lines, places, posts = [], first = '') {
  const graph = buildGraph(lines);
  const at = (k) => graph.points.get(k);
  const lats = lines.flat().map((p) => p.lat), lons = lines.flat().map((p) => p.lon);
  const box = [Math.min(...lats) - 0.14, Math.max(...lats) + 0.14, Math.min(...lons) - 0.22, Math.max(...lons) + 0.22];

  const near = [];
  for (const place of places) {
    if (place.lat < box[0] || place.lat > box[1] || place.lon < box[2] || place.lon > box[3]) continue;
    let best = null;
    for (const s of graph.segments) {
      const hit = toSegment(place, at(s.a), at(s.b));
      if (hit.meters <= radius(place) && (!best || hit.meters < best.meters)) best = { ...hit, s };
    }
    if (best) near.push({ place, ...best });
  }

  // Вісь дороги: дві найдальші одна від одної точки.
  const center = { lat: (box[0] + box[1]) / 2, lon: (box[2] + box[3]) / 2 };
  const reach = (p) => [...graph.points.values()].reduce((best, q) => {
    const d = toSegment(q, p, p).meters;
    return d > best.d ? { d, q } : best;
  }, { d: -1 }).q;
  const west = reach(center);
  const east = reach(west);
  let axis = [east.lon - west.lon, east.lat - west.lat];
  if (axis[0] < 0) axis = [-axis[0], -axis[1]];
  const along = (p) => (p.lon - center.lon) * axis[0] + (p.lat - center.lat) * axis[1];

  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
  let turn = 1;
  if (posts.length > 1) {
    const km = mean(posts.map((p) => p.km)), where = mean(posts.map(along));
    turn = Math.sign(posts.reduce((sum, p) => sum + (p.km - km) * (along(p) - where), 0)) || 1;
  } else {
    const start = near.find((n) => n.place.name === first);
    const middle = mean([...graph.points.values()].map(along));
    if (start && along(start.place) > middle) turn = -1;
  }

  const ordered = parts(graph)
    .map((part) => ({
      ...part,
      back: turn * (along(at(part.to)) - along(at(part.from))) < 0,
      where: turn * mean([...part.dist.keys()].map((k) => along(at(k)))),
    }))
    .sort((a, b) => a.where - b.where)
    .flatMap((part) => near
      .filter((n) => part.dist.has(n.s.a))
      .map((n) => ({ n, d: part.dist.get(n.s.a) + n.t * (part.dist.get(n.s.b) - part.dist.get(n.s.a)) }))
      .sort((a, b) => (part.back ? b.d - a.d : a.d - b.d))
      .map(({ n }) => {
        const item = [n.place.name, n.place.kind === 'village' ? 0 : 1];
        const a = at(n.s.a), b = at(n.s.b);
        if (n.meters <= BESIDE) item.push(five(a.lat + n.t * (b.lat - a.lat)), five(a.lon + n.t * (b.lon - a.lon)));
        return item;
      }));
  return ordered.filter(([name], i) => !i || name !== ordered[i - 1][0]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const elements = await request('node(area.ua)["place"~"^(city|town|village)$"];out;', process.argv[2]);
  const places = elements
    .map(({ lat, lon, tags }) => ({ lat, lon, kind: tags.place, people: Number(tags.population) || 0, name: (tags['name:uk'] ?? tags.name ?? '').trim() }))
    .filter((p) => /\p{Script=Cyrillic}/u.test(p.name));
  if (places.length < 15000) throw new Error(`Сервер повернув лише ${places.length} пунктів, файл не змінено.`);

  const [{ roads }, { names }, { posts }] = await Promise.all(['roads.json', 'catalog.json', 'posts.json'].map(readData));
  const found = [];
  for (const [ref, lines] of Object.entries(roads)) {
    if (!'МНРТ'.includes(ref[0])) continue;
    const first = (names[ref] ?? '').split(/\s+[–—-]\s*|\s*[–—-]\s+/)[0].trim();
    const list = settlementsAlong(lines.map(unpackLine), places, posts.filter((p) => p.ref === ref), first);
    if (list.length) found.push([ref, list]);
  }
  const bytes = await writeData('places.json', 'roads', sorted(found));
  console.log(`Пунктів: ${places.length}, трас із пунктами: ${found.length}, байтів: ${bytes}`);
}
