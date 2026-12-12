// Спільне для скриптів, що будують файли доріг.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { simplify } from '../js/geo.js';
import { packLine, roadRefs } from '../js/data.js';
import { overpass } from './overpass.mjs';

const AREA = 'area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;';
const data = (name) => new URL(`../data/${name}`, import.meta.url);

export const byRef = (patterns) => `way(area.ua)["highway"]["ref"~"(^|;) *(${patterns}) *(;|$)"];out tags geom;`;
export const ROUTES = 'rel(area.ua)["type"="route"]["route"="road"]["ref"];out tags;';

// Відповіді можна зберегти в папці, щоб після збою не завантажувати повторно.
export async function request(body, cacheDir) {
  const query = `[out:json][timeout:300];${AREA}${body}`;
  const file = cacheDir && join(cacheDir, `q-${createHash('sha256').update(query).digest('hex').slice(0, 12)}.json`);
  let elements = file && (await readFile(file, 'utf8').then(JSON.parse, () => null));
  if (!elements) {
    elements = await overpass(query);
    if (file) await writeFile(file, JSON.stringify(elements));
  }
  return elements;
}

export async function download(chunks, cacheDir) {
  const ways = new Map();
  for (const [i, body] of chunks.entries()) {
    const elements = await request(body, cacheDir);
    for (const way of elements) ways.set(way.id, way);
    console.log(`Порція ${i + 1} з ${chunks.length}: ліній ${elements.length}`);
  }
  return [...ways.values()];
}

// Спрощені й запаковані лінії за номерами трас, які задовольняють wanted.
export function buildLines(ways, wanted) {
  // Округлення до 1e-5° (близько метра). Спільні точки ліній не спрощуємо, щоб дорога не розпалася.
  const round = (v) => Math.round(v * 1e5) / 1e5;
  const key = (p) => `${p.lat},${p.lon}`;
  const uses = new Map();
  const lines = ways.map((way) => {
    const line = way.geometry
      .map((p) => ({ lat: round(p.lat), lon: round(p.lon) }))
      .filter((p, i, all) => !i || key(p) !== key(all[i - 1]));
    for (const p of line) uses.set(key(p), (uses.get(key(p)) ?? 0) + 1);
    return { refs: roadRefs(way.tags.ref), line };
  });

  const found = new Map();
  let points = 0;
  for (const { refs, line } of lines) {
    if (line.length < 2 || !refs.some(wanted)) continue;
    const short = simplify(line, 8, (p) => uses.get(key(p)) > 1);
    points += short.length;
    for (const ref of new Set(refs.filter(wanted))) {
      if (!found.has(ref)) found.set(ref, []);
      found.get(ref).push(packLine(short));
    }
  }
  return { found, points };
}

// Назва маршруту без номера на початку: «Автошлях М 06 Київ — Чоп» → «Київ — Чоп».
const clean = (text = '') =>
  text
    .replace(/^\s*(автомобільна дорога|автодорога|автошлях)?\s*(державного значення|територіального значення)?\s*/i, '')
    .replace(/^[МНРТОСMHPTOC][\s‑–-]*\d\d?([\s‑–-]*\d\d){0,2}(?![\d\p{L}])/u, '')
    .replace(/^[\s:,.«»"()‑–—-]+|[\s:,«»"(‑–—-]+$/g, '')
    .trim();

export function routeNames(relations) {
  const names = {};
  // Якщо маршрутів із тим самим номером кілька, беремо назву з двома кінцями, далі коротшу.
  const better = (a, b) => Number(/[—–-]/.test(a)) - Number(/[—–-]/.test(b)) || b.length - a.length;
  for (const { tags } of relations) {
    const ends = tags.from && tags.to ? `${tags.from} — ${tags.to}` : '';
    const name = [tags['name:uk'], tags.name, tags['description:uk'], tags.description, ends].map(clean).find((n) => /\p{L}{3}/u.test(n));
    if (!name) continue;
    for (const ref of roadRefs(tags.ref)) if (!names[ref] || better(name, names[ref]) > 0) names[ref] = name;
  }
  return names;
}

// Один запис на рядок, щоб зміни між оновленнями було видно.
export async function writeData(name, key, entries) {
  const head = JSON.stringify({ source: '© OpenStreetMap contributors, ODbL 1.0', date: new Date().toISOString().slice(0, 10) });
  const body = entries.map(([ref, value]) => `${JSON.stringify(ref)}:${JSON.stringify(value)}`).join(',\n');
  const text = `${head.slice(0, -1)},${JSON.stringify(key)}:{\n${body}\n}}\n`;
  await mkdir(data(''), { recursive: true });
  await writeFile(data(name), text);
  return Buffer.byteLength(text);
}

export const readData = (name) => readFile(data(name), 'utf8').then(JSON.parse);
export const sorted = (entries) => [...entries].sort(([a], [b]) => a.localeCompare(b, 'uk'));
