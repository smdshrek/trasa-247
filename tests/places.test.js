import test from 'node:test';
import assert from 'node:assert/strict';
import { settlementsAlong, radius } from '../scripts/build-places.mjs';
import { withKm } from '../scripts/build-pages.mjs';
import { packLine } from '../js/data.js';

// Пряма дорога із заходу на схід, задана двома частинами в довільному порядку.
const at = (lon, lat = 50) => ({ lat, lon });
const lines = [[at(30.2), at(30.4)], [at(30), at(30.2)]];
const village = (name, lon, lat = 50.002) => ({ name, lon, lat, kind: 'village', people: 0 });
const places = [village('Східне', 30.38), village('Західне', 30.02), village('Середнє', 30.21), village('Далеке', 30.1, 50.05)];
const names = (list) => list.map(([name]) => name);

test('пункти біля дороги йдуть по порядку, далекі не потрапляють', () => {
  assert.deepEqual(names(settlementsAlong(lines, places)), ['Західне', 'Середнє', 'Східне']);
});

test('напрямок беремо з кілометрів, а без них з назви траси', () => {
  const posts = [{ ...at(30.05), km: 90 }, { ...at(30.35), km: 70 }];
  assert.deepEqual(names(settlementsAlong(lines, places, posts)), ['Східне', 'Середнє', 'Західне']);
  assert.deepEqual(names(settlementsAlong(lines, places, [], 'Східне')), ['Східне', 'Середнє', 'Західне']);
});

test('велике місто враховуємо й тоді, коли траса його оминає', () => {
  assert.ok(radius({ kind: 'city', people: 900000 }) > radius({ kind: 'city', people: 80000 }));
  assert.ok(radius({ kind: 'city', people: 80000 }) > radius({ kind: 'village' }));
});

test('кілометр пункту називаємо лише поруч із відомими стовпчиками', () => {
  const road = [packLine([at(30), at(30.2), at(30.4), at(31)])];
  const posts = [{ ...at(30.02), km: 100 }, { ...at(30.16), km: 110 }];
  const list = withKm([['Поруч', 0, 50, 30.09], ['Далеко', 0, 50, 30.9], ['Оминають', 1]], road, posts);
  assert.deepEqual(list, [{ name: 'Поруч', town: 0, km: 105 }, { name: 'Далеко', town: 0, km: null }, { name: 'Оминають', town: 1, km: null }]);
});
