// Завантажує кілометрові стовпчики України з OpenStreetMap у data/posts.json.
// Запуск: node scripts/build-data.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { distanceToLine, haversine } from '../js/geo.js';
import { roadRef, toPost } from '../js/data.js';
import { overpass } from './overpass.mjs';

const QUERY =
  '[out:json][timeout:180];' +
  'area["ISO3166-1"="UA"]["admin_level"="2"]->.ua;' +
  'node(area.ua)["highway"="milestone"]["distance"]->.posts;' +
  '.posts out;' +
  'way(around.posts:60)["highway"]["ref"];out tags geom;';

// Стовпчики, які в OpenStreetMap стоять не на своєму місці (перевірено записами з дороги).
// Без цього списку вони повернулися б після наступного оновлення даних.
const WRONG = [
  { ref: 'М-11', km: 9, lat: 49.820003, lon: 23.909157 }, // на пів кілометра ближче до 10-го
  { ref: 'М-05', km: 0, lat: 48.2648539, lon: 26.624845 }, // за 268 км від М-05, на Буковині; 0 км М-05 у Києві
];
const isWrong = (post) =>
  WRONG.some((w) => w.ref === post.ref && w.km === post.km && haversine(w, post) < 100);

const elements = await overpass(QUERY);
const roads = elements
  .filter((e) => e.type === 'way')
  .map((e) => ({ ref: roadRef(e.tags.ref), geometry: e.geometry }))
  .filter((road) => road.ref);

const posts = [];
for (const element of elements.filter((e) => e.type === 'node')) {
  const post = toPost(element);
  if (!post) continue;
  if (!post.ref) {
    // Грубий відбір за першою точкою лінії, щоб не рахувати відстань до всіх доріг країни.
    let best = 60;
    for (const road of roads) {
      const [start] = road.geometry;
      if (Math.abs(start.lat - post.lat) > 0.5 || Math.abs(start.lon - post.lon) > 0.8) continue;
      const distance = distanceToLine(post, road.geometry);
      if (distance <= best) {
        best = distance;
        post.ref = road.ref;
      }
    }
  }
  if (!isWrong(post)) posts.push(post);
}

if (!posts.length) throw new Error('Сервер не повернув жодного стовпчика, файл не змінено.');
posts.sort((a, b) => (a.ref ?? 'я').localeCompare(b.ref ?? 'я', 'uk') || a.km - b.km);

const head = JSON.stringify({
  source: '© OpenStreetMap contributors, ODbL 1.0',
  date: new Date().toISOString().slice(0, 10),
});
// Один стовпчик на рядок, щоб зміни між оновленнями було видно.
const body = posts.map((p) => JSON.stringify(p)).join(',\n');
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/posts.json', import.meta.url), `${head.slice(0, -1)},"posts":[\n${body}\n]}\n`);

console.log(`Стовпчиків: ${posts.length}, з номером траси: ${posts.filter((p) => p.ref).length}`);
