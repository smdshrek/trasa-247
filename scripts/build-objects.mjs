// Камери швидкості й залізничні переїзди з OpenStreetMap: data/objects.json.
// Запуск: node scripts/build-objects.mjs
//
// Об'єкт: {t:'cam'|'rail', lat, lon, b:[курси руху, для яких він діє], r:[номери трас], v:обмеження}.
// Крим і Севастополь не беремо: перевірити дані там неможливо.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { overpass } from './overpass.mjs';
import { roadRefs } from '../js/data.js';
import { distanceToLine, haversine } from '../js/geo.js';

const AREA = '[out:json][timeout:280];area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;';
// Дороги, за якими визначаємо напрямок камери, що стоїть поруч із лінією, а не на ній.
const DRIVABLE = '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$';

export const QUERIES = {
  cameras:
    AREA +
    'node(area.ua)["highway"="speed_camera"]->.c;' +
    `(.c;way(bn.c)["highway"];way(around.c:40)["highway"~"${DRIVABLE}"];);out body geom;`,
  crossings:
    AREA +
    'node(area.ua)["railway"="level_crossing"]->.x;' +
    '(.x;way(bn.x)["railway"];way(bn.x)["highway"];);out body geom;',
  excluded:
    '[out:json][timeout:280];(area["ISO3166-2"="UA-43"];area["ISO3166-2"="UA-40"];)->.k;' +
    '(node(area.k)["highway"="speed_camera"];node(area.k)["railway"="level_crossing"];);out ids;',
};

// Від головніших до другорядних: камера на перехресті дивиться на головну дорогу.
const RANK = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];
const rank = (way) => (RANK.indexOf(way.tags.highway) + 1 || RANK.length + 1);
const byRank = (a, b) => rank(a) - rank(b) || a.id - b.id;

const rad = (d) => (d * Math.PI) / 180;
const bearing = (a, b) =>
  Math.round((Math.atan2((b.lon - a.lon) * Math.cos(rad(a.lat)), b.lat - a.lat) / rad(1) + 360) % 360) % 360;
const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const reverse = (b) => (b + 180) % 360;

// Курс дороги (за напрямком її лінії) біля вузла на ній або біля точки поруч.
function courseAt(way, node) {
  const line = way.geometry;
  let i = way.nodes.indexOf(node.id);
  if (i >= 0) return bearing(line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]);
  let best = Infinity;
  for (let k = 1; k < line.length; k++) {
    const dist = distanceToLine(node, [line[k - 1], line[k]]);
    if (dist < best) [best, i] = [dist, k];
  }
  return bearing(line[i - 1], line[i]);
}

// У який бік лінії дозволено їхати: 1 за нею, -1 проти, 0 в обидва.
function oneway({ tags }) {
  if (tags.oneway === '-1') return -1;
  if (['yes', '1', 'true'].includes(tags.oneway)) return 1;
  if (tags.oneway === 'no') return 0;
  return tags.highway === 'motorway' || tags.junction === 'roundabout' ? 1 : 0;
}

function courses(way, node, direction) {
  const forward = courseAt(way, node);
  const way1 = oneway(way);
  if (way1) return [way1 === 1 ? forward : reverse(forward)];
  if (direction === 'forward') return [forward];
  if (direction === 'backward') return [reverse(forward)];
  // Число в direction буває курсом руху, а буває тим, куди дивиться камера, тому його не враховуємо.
  return [forward, reverse(forward)];
}

const SPEEDS = { 'UA:urban': '50', 'UA:rural': '90' };

// Обмеження називаємо лише коли камера й дорога кажуть те саме.
function limit(camera, way) {
  if (camera['maxspeed:conditional'] || way['maxspeed:conditional']) return undefined;
  const own = camera.maxspeed;
  const road = SPEEDS[way.maxspeed] ?? way.maxspeed;
  return /^\d+$/.test(own ?? '') && own === road ? Number(own) : undefined;
}

const mainLine = ({ tags }) =>
  tags.railway === 'rail' && !tags.service && !['industrial', 'military', 'tourism'].includes(tags.usage);

const publicRoad = ({ tags }) =>
  ['trunk', 'primary', 'secondary', 'tertiary'].includes(tags.highway) ||
  (['unclassified', 'residential'].includes(tags.highway) && roadRefs(tags.ref).length > 0);

// Вузол → лінії, що проходять через нього.
function waysByNode(ways) {
  const found = new Map();
  for (const way of ways) {
    for (const id of way.nodes) {
      if (!found.has(id)) found.set(id, []);
      found.get(id).push(way);
    }
  }
  return found;
}

function split(elements, excluded) {
  const ways = elements.filter((e) => e.type === 'way' && e.tags && e.geometry);
  const nodes = elements.filter((e) => e.type === 'node' && !excluded.has(e.id));
  return { ways, nodes, on: waysByNode(ways) };
}

export function toCameras(elements, excluded = new Set()) {
  const { ways, nodes, on } = split(elements, excluded);
  const roads = ways.filter((w) => w.tags.highway);
  return nodes
    .filter((n) => n.tags?.highway === 'speed_camera')
    .flatMap((node) => {
      let way = (on.get(node.id) ?? []).filter((w) => w.tags.highway).sort(byRank)[0];
      if (!way) {
        const near = roads
          .map((w) => ({ w, dist: distanceToLine(node, w.geometry) }))
          .filter((c) => c.dist <= 40)
          .sort((a, b) => a.dist - b.dist || a.w.id - b.w.id)[0];
        way = near?.w;
      }
      // Без дороги невідомо, кому показувати попередження.
      if (!way) return [];
      const v = limit(node.tags, way.tags);
      return [{ t: 'cam', lat: node.lat, lon: node.lon, b: courses(way, node, node.tags.direction), r: roadRefs(way.tags.ref), ...(v && { v }) }];
    });
}

export function toCrossings(elements, excluded = new Set()) {
  const { nodes, on } = split(elements, excluded);
  return nodes.flatMap((node) => {
    const lines = on.get(node.id) ?? [];
    const way = lines.filter(publicRoad).sort(byRank)[0];
    if (!way || !lines.some(mainLine)) return [];
    return [{ t: 'rail', lat: node.lat, lon: node.lon, b: courses(way, node), r: roadRefs(way.tags.ref) }];
  });
}

// Кілька точок на кількох коліях чи смугах для водія один об'єкт.
export function merge(objects, metres = 60) {
  const kept = [];
  for (const object of [...objects].sort((a, b) => a.lat - b.lat || a.lon - b.lon)) {
    const twin = kept.findLast(
      (k) => k.t === object.t && haversine(k, object) < metres && object.b.every((b) => k.b.some((c) => angle(b, c) < 45)),
    );
    if (!twin) {
      kept.push({ ...object });
      continue;
    }
    twin.r = [...new Set([...twin.r, ...object.r])];
    if (twin.v !== object.v) delete twin.v;
  }
  const round = (v) => Math.round(v * 1e5) / 1e5;
  return kept.map((k) => ({ ...k, lat: round(k.lat), lon: round(k.lon) })).sort((a, b) => a.lat - b.lat || a.lon - b.lon);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const excluded = new Set((await overpass(QUERIES.excluded)).map((e) => e.id));
  const cameras = merge(toCameras(await overpass(QUERIES.cameras), excluded));
  const crossings = merge(toCrossings(await overpass(QUERIES.crossings), excluded));
  if (cameras.length < 200 || crossings.length < 1000) {
    throw new Error(`Підозріло мало (камер ${cameras.length}, переїздів ${crossings.length}), файл не змінено.`);
  }
  const head = JSON.stringify({ source: '© OpenStreetMap contributors, ODbL 1.0', date: new Date().toISOString().slice(0, 10) });
  const body = [...cameras, ...crossings].map((o) => JSON.stringify(o)).join(',\n');
  await writeFile(new URL('../data/objects.json', import.meta.url), `${head.slice(0, -1)},"objects":[\n${body}\n]}\n`);
  console.log(`Камер: ${cameras.length} (з обмеженням ${cameras.filter((c) => c.v).length}), переїздів: ${crossings.length}`);
}
