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

test('пошук за назвою: спершу траси, що починаються з пункту, сміттєві назви місцевих доріг сховано', () => {
  const catalog = [
    { ref: 'М-06', name: 'Київ – Чоп (на м. Будапешт через мм. Львів, Мукачево і Ужгород)' },
    { ref: 'М-09', name: 'Тернопіль – Львів – Рава-Руська (на м. Люблін)' },
    { ref: 'М-10', name: 'Львів – Краковець (на м. Краків)' },
    { ref: 'Т-14-16', name: 'Львів – Пустомити – Меденичі' },
    { ref: 'С-09-01-08', name: 'А/д Мукачево - Львів) - Старі Богородчани' },
    { ref: 'О-18-13-05', name: 'Острів-Митниця-на Лешнів Львівської обл.' },
  ];
  assert.deepEqual(searchRoads(catalog, 'львів').map((r) => r.ref), ['М-10', 'Т-14-16', 'М-09', 'О-18-13-05', 'М-06']);
  // Сміттєва назва не заважає знайти трасу за номером.
  assert.deepEqual(searchRoads(catalog, 'с-09-01-08').map((r) => r.ref), ['С-09-01-08']);
});

test('пошук населеного пункту: міста першими, а номер траси пунктом не вважається', async () => {
  const { searchPlaces } = await import('../js/data.js');
  const names = async (q) => (await searchPlaces(q)).map((p) => p.name);
  assert.ok((await names('львів'))[0] === 'Львів');
  assert.deepEqual(await names('м-06'), []);
  assert.deepEqual(await names('л'), []);
  const [kyiv] = await searchPlaces('київ');
  assert.deepEqual([kyiv.name, kyiv.lat > 50, kyiv.lat < 51], ['Київ', true, true]);
});
