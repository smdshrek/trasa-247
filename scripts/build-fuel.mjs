// Завантажує автозаправки України з OpenStreetMap у data/fuel.json.
// Запуск: node scripts/build-fuel.mjs
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { overpass } from './overpass.mjs';

const QUERY =
  '[out:json][timeout:180];' +
  'area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;' +
  'nwr(area.ua)["amenity"="fuel"];out center;';

// Відомчі й приватні заправки водієві не допоможуть.
const CLOSED = ['private', 'no'];

// Елементи OpenStreetMap → [lat, lon, назва]. Назва: мережа, оператор або власне ім'я, порожня, якщо їх немає.
export function toStations(elements) {
  const round = (v) => Math.round(v * 1e5) / 1e5;
  return elements
    .filter((e) => !CLOSED.includes(e.tags?.access))
    .map((e) => {
      const { lat, lon } = e.center ?? e;
      const name = e.tags?.brand ?? e.tags?.['name:uk'] ?? e.tags?.name ?? e.tags?.operator ?? '';
      return [round(lat), round(lon), name.trim().slice(0, 60)];
    })
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
    // Сталий порядок, щоб між оновленнями було видно лише справжні зміни.
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const stations = toStations(await overpass(QUERY));
  if (!stations.length) throw new Error('Сервер не повернув жодної заправки, файл не змінено.');
  const head = JSON.stringify({ source: '© OpenStreetMap contributors, ODbL 1.0', date: new Date().toISOString().slice(0, 10) });
  const body = stations.map((s) => JSON.stringify(s)).join(',\n');
  await writeFile(new URL('../data/fuel.json', import.meta.url), `${head.slice(0, -1)},"stations":[\n${body}\n]}\n`);
  console.log(`Заправок: ${stations.length}`);
}
