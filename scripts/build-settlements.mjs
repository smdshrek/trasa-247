// Усі населені пункти України для підказки назви на знаку: data/settlements.json.
// Запуск: node scripts/build-settlements.mjs
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { overpass } from './overpass.mjs';

const QUERY =
  '[out:json][timeout:280];' +
  'area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;' +
  'node(area.ua)["place"~"^(city|town|village|hamlet)$"];out;';

// Розмір пункту: чим більший, тим далі від центру може стояти його знак.
const SIZE = { city: 3, town: 2, village: 1, hamlet: 0 };

// Елементи OpenStreetMap → [lat, lon, назва, розмір].
export function toSettlements(elements) {
  const round = (v) => Math.round(v * 1e4) / 1e4;
  return elements
    .map((e) => [round(e.lat), round(e.lon), (e.tags?.['name:uk'] ?? e.tags?.name ?? '').trim().slice(0, 60), SIZE[e.tags?.place]])
    .filter(([, , name, size]) => /\p{Script=Cyrillic}/u.test(name) && size !== undefined)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const places = toSettlements(await overpass(QUERY));
  if (places.length < 20000) throw new Error(`Сервер повернув лише ${places.length} пунктів, файл не змінено.`);
  const head = JSON.stringify({ source: '© OpenStreetMap contributors, ODbL 1.0', date: new Date().toISOString().slice(0, 10) });
  const body = places.map((p) => JSON.stringify(p)).join(',\n');
  await writeFile(new URL('../data/settlements.json', import.meta.url), `${head.slice(0, -1)},"places":[\n${body}\n]}\n`);
  console.log(`Населених пунктів: ${places.length}`);
}
