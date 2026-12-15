// Початок кожної траси (точка нульового кілометра), з якої рахуються орієнтовні стовпчики
// там, де відомих стовпчиків немає: data/guess.json. Запуск (після build-places.mjs): node scripts/build-guess.mjs
import { pathToFileURL } from 'node:url';
import { buildGraph, distancesFrom, haversine } from '../js/geo.js';
import { unpackLine } from '../js/data.js';
import { readData, writeData, sorted } from './roads-lib.mjs';

const at = (node) => ({ a: node, b: node, t: 0, len: 0 });
const farthest = (graph, node) => [...distancesFrom(graph, [at(node)]).dist].reduce((best, next) => (next[1] > best[1] ? next : best));

// Кінець дороги, ближчий до першого пункту вздовж неї (пункти там уже стоять за порядком кілометрів
// або від першого міста в назві траси), або null, якщо пунктів із координатами замало.
export function startOf(lines, places) {
  const spots = places.filter((p) => p.length > 3);
  if (spots.length < 2 || !lines.length) return null;
  const graph = buildGraph(lines);
  const [a] = farthest(graph, graph.points.keys().next().value);
  const [b, meters] = farthest(graph, a);
  const [first, last] = [spots[0], spots.at(-1)].map(([, , lat, lon]) => ({ lat, lon }));
  const [pa, pb] = [graph.points.get(a), graph.points.get(b)];
  const forward = haversine(pa, first) + haversine(pb, last);
  const backward = haversine(pb, first) + haversine(pa, last);
  const start = forward <= backward ? pa : pb;
  return [Math.round(start.lat * 1e5) / 1e5, Math.round(start.lon * 1e5) / 1e5, Math.round(meters / 1000)];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [{ roads }, { roads: places }] = await Promise.all(['roads.json', 'places.json'].map(readData));
  const found = [];
  for (const [ref, lines] of Object.entries(roads)) {
    const start = places[ref] && startOf(lines.map(unpackLine), places[ref]);
    if (start) found.push([ref, start]);
  }
  const bytes = await writeData('guess.json', 'roads', sorted(found));
  console.log(`Трас із початком: ${found.length} з ${Object.keys(roads).length}, байтів: ${bytes}`);
}
