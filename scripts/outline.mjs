// Приблизний контур України для вирізання офлайн-карти: крайні точки доріг
// у кожній смузі широти, з запасом близько 8 км.
// Запуск: node scripts/outline.mjs контур.geojson
import { writeFile } from 'node:fs/promises';
import { unpackLine } from '../js/data.js';
import { readData } from './roads-lib.mjs';

const step = 0.25, pad = 0.1, bands = new Map();
for (const file of ['roads.json', 'roads-local.json']) {
  for (const lines of Object.values((await readData(file)).roads)) {
    for (const line of lines) {
      for (const p of unpackLine(line)) {
        const i = Math.floor(p.lat / step);
        const [west, east] = bands.get(i) ?? [p.lon, p.lon];
        bands.set(i, [Math.min(west, p.lon), Math.max(east, p.lon)]);
      }
    }
  }
}

const west = [], east = [];
for (const i of [...bands.keys()].sort((a, b) => a - b)) {
  const [w, e] = bands.get(i);
  west.push([w - pad, i * step], [w - pad, (i + 1) * step]);
  east.push([e + pad, i * step], [e + pad, (i + 1) * step]);
}
const ring = [...east, ...west.reverse()];
ring.push(ring[0]);
await writeFile(process.argv[2], JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }));
