import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// data.js читає файли через fetch; у тесті віддаємо їх із диска.
globalThis.fetch = async (url) => new Response(readFileSync(url));
const { roadsInView, roadAt, roadsAt, searchRoads } = await import('../js/data.js');

test('пошук «м10» знаходить М-10 з відгалуженням, але не М-01-01', () => {
  const catalog = ['М-01-01', 'М-10', 'М-10-01'].map((ref) => ({ ref }));
  assert.deepEqual(searchRoads(catalog, 'м10').map((r) => r.ref), ['М-10', 'М-10-01']);
  assert.deepEqual(searchRoads(catalog, 'м-10-01').map((r) => r.ref), ['М-10-01']);
});

test('на спільній ділянці відомі обидві траси, головна перша', async () => {
  assert.deepEqual(await roadsAt({ lat: 49.911334, lon: 23.394585 }), ['М-10', 'Р-40']);
  assert.deepEqual(await roadsAt({ lat: 49.0, lon: 22.0 }), []);
});

test('на спільній ділянці показуємо вищу за категорією трасу', async () => {
  // Біля Яворова Р-40 кілька кілометрів іде по М-10.
  assert.equal(await roadAt({ lat: 49.911334, lon: 23.394585 }), 'М-10');
  // Поза спільною ділянкою Р-40 лишається Р-40.
  assert.equal(await roadAt({ lat: 49.802177, lon: 23.371886 }), 'Р-40');
});

test('Львівська кільцева є на карті, а основна траса головніша за відгалуження', async () => {
  // М-10-01 біля Сокільників і місце, де вона йде разом із М-11.
  assert.deepEqual(await roadsAt({ lat: 49.8205, lon: 23.913 }), ['М-11', 'М-10-01']);
});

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
