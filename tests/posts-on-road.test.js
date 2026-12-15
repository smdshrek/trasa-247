import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { distanceToLine } from '../js/geo.js';
import { unpackLine } from '../js/data.js';

const read = async (name) => JSON.parse(await readFile(new URL(`../data/${name}`, import.meta.url), 'utf8'));

// Кримські стовпчики, чия траса в OpenStreetMap записана під іншим номером (див. README).
const KNOWN_OFF_ROAD = new Set(['Н-18/0']);

test('стовпчик стоїть поруч зі своєю трасою', async () => {
  const [{ posts }, { roads }] = await Promise.all([read('posts.json'), read('roads.json')]);
  const far = posts
    .filter((p) => p.ref && roads[p.ref] && !KNOWN_OFF_ROAD.has(`${p.ref}/${p.km}`))
    .map((p) => ({ p, meters: Math.min(...roads[p.ref].map((line) => distanceToLine(p, unpackLine(line)))) }))
    .filter((x) => x.meters > 200);
  assert.deepEqual(far.map((x) => `${x.p.ref} ${x.p.km} км: ${Math.round(x.meters)} м від траси`), [],
    'стовпчик далеко від своєї траси: перевірте його в OpenStreetMap або додайте в WRONG у scripts/build-data.mjs');
});
