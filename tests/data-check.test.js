import test from 'node:test';
import assert from 'node:assert/strict';
import { changed, shrunk } from '../scripts/check-data.mjs';

const data = (posts, roads, date = '2026-01-01') => ({
  'settlements.json': { date, places: [[50, 30, 'Київ', 3]] },
  'fuel.json': { date, stations: [[50, 30, 'ОККО']] },
  'objects.json': { date, objects: [{ t: 'cam' }, { t: 'rail' }] },
  'posts.json': { date, posts: Array.from({ length: posts }, (_, i) => ({ km: i, ref: 'М-06' })) },
  'roads.json': { date, roads: Object.fromEntries(Array.from({ length: roads }, (_, i) => [`Т-${i}`, [[1, 2, 3, 4]]])) },
  'roads-local.json': { date, roads: { 'О-01-01-01': [[1, 2]] } },
  'catalog.json': { date, names: { 'М-06': 'Київ – Чоп' } },
  'places.json': { date, roads: { 'М-06': [['Київ', 1]] } },
  'guess.json': { date, roads: { 'М-06': [50.4, 30.3, 800] } },
});

test('невеликі зміни проходять, а обрізані дані ні', () => {
  assert.deepEqual(shrunk(data(100, 40), data(95, 39)), []);
  assert.match(shrunk(data(100, 40), data(50, 40)).join(), /стовпчиків: було 100, стало 50/);
  assert.match(shrunk(data(100, 40), data(100, 20)).join(), /доріг державного значення: було 40, стало 20/);
});

test('нова дата сама по собі не є зміною', () => {
  assert.equal(changed(data(10, 4), data(10, 4, '2026-02-01')), false);
  assert.equal(changed(data(10, 4), data(11, 4)), true);
});
