import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// data.js читає файли через fetch; у тесті віддаємо їх із диска.
globalThis.fetch = async (url) => new Response(readFileSync(url));
const { roadsInView } = await import('../js/data.js');

const ukraine = { south: 44, west: 22, north: 53, east: 41 };
const letters = (roads) => [...new Set(roads.map((r) => r.ref[0]))].sort().join('');

test('здалеку лише міжнародні та національні дороги', async () => {
  assert.equal(letters(await roadsInView(ukraine, 6)), 'МН');
});

test('місцеві дороги лише зблизька і тільки в межах видимого', async () => {
  const lviv = { south: 49.7, west: 23.8, north: 49.95, east: 24.2 };
  assert.ok(!letters(await roadsInView(lviv, 9)).includes('С'));
  const near = await roadsInView(lviv, 11);
  assert.ok(letters(near).includes('С'));
  assert.ok(near.length < 200);
});
