// Завантажує геометрію трас, на яких є стовпчики, у data/roads.json.
// Запуск: node scripts/build-roads.mjs [папка для проміжних відповідей]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { simplify } from '../js/geo.js';
import { packLine, roadRefs } from '../js/data.js';
import { overpass } from './overpass.mjs';

const cacheDir = process.argv[2];
const { posts } = JSON.parse(await readFile(new URL('../data/posts.json', import.meta.url)));
const refs = [...new Set(posts.map((p) => p.ref).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk'));

// В OSM той самий номер пишуть по-різному: «О-04-07-01», «О040701», латиницею. Ловимо всі варіанти.
const LATIN = { М: 'M', Н: 'H', Р: 'P', Т: 'T', О: 'O', С: 'C' };
const pattern = (ref) => {
  const [letter, ...numbers] = ref.split('-');
  return `(${letter}|${LATIN[letter]})[^0-9;]{0,3}${numbers.map((n) => n.replace(/^0/, '0?')).join('[^0-9;]{0,3}')}`;
};

// Один запит на всі траси завеликий для сервера, тому ділимо на порції.
const CHUNK = 22;
const ways = new Map();
for (let i = 0; i < refs.length; i += CHUNK) {
  const part = i / CHUNK + 1;
  const file = cacheDir && join(cacheDir, `roads2-${part}.json`);
  let elements = file && (await readFile(file, 'utf8').then(JSON.parse, () => null));
  if (!elements) {
    elements = await overpass(
      '[out:json][timeout:300];' +
        'area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;' +
        `way(area.ua)["highway"]["ref"~"(^|;) *(${refs.slice(i, i + CHUNK).map(pattern).join('|')}) *(;|$)"];` +
        'out tags geom;',
    );
    if (file) await writeFile(file, JSON.stringify(elements));
  }
  for (const way of elements) ways.set(way.id, way);
  console.log(`Порція ${part} з ${Math.ceil(refs.length / CHUNK)}: ліній ${elements.length}`);
}

// Округлення до 1e-5° (близько метра). Спільні точки ліній не спрощуємо, щоб дорога не розпалася.
const round = (v) => Math.round(v * 1e5) / 1e5;
const key = (p) => `${p.lat},${p.lon}`;
const uses = new Map();
const lines = [...ways.values()].map((way) => {
  const line = way.geometry
    .map((p) => ({ lat: round(p.lat), lon: round(p.lon) }))
    .filter((p, i, all) => !i || key(p) !== key(all[i - 1]));
  for (const p of line) uses.set(key(p), (uses.get(key(p)) ?? 0) + 1);
  return { refs: roadRefs(way.tags.ref), line };
});

const wanted = new Set(refs);
const roads = Object.fromEntries(refs.map((ref) => [ref, []]));
let points = 0;
for (const { refs: own, line } of lines) {
  if (line.length < 2) continue;
  const short = simplify(line, 8, (p) => uses.get(key(p)) > 1);
  points += short.length;
  for (const ref of own) if (wanted.has(ref)) roads[ref].push(packLine(short));
}

const missing = refs.filter((ref) => !roads[ref].length);
if (missing.length === refs.length) throw new Error('Сервер не повернув доріг, файл не змінено.');

const head = JSON.stringify({
  source: '© OpenStreetMap contributors, ODbL 1.0',
  date: new Date().toISOString().slice(0, 10),
});
const body = refs.map((ref) => `${JSON.stringify(ref)}:${JSON.stringify(roads[ref])}`).join(',\n');
const text = `${head.slice(0, -1)},"roads":{\n${body}\n}}\n`;
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/roads.json', import.meta.url), text);

console.log(`Трас: ${refs.length - missing.length}, ліній: ${ways.size}, точок: ${points}, байтів: ${Buffer.byteLength(text)}`);
if (missing.length) console.log(`Без геометрії: ${missing.join(', ')}`);
