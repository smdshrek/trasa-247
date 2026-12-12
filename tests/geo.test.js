import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, locate, pointBetween, haversine, simplify } from '../js/geo.js';
import { normalizeRef, roadRef, toPost, packLine, unpackLine } from '../js/data.js';

// Пряма дорога на північ: 0.001° широти ≈ 111,2 м.
const at = (meters) => ({ lat: 50 + meters / 111195, lon: 30 });
const road = [[at(0), at(2000), at(4000)], [at(4050), at(6000), at(10000)]];
const post = (meters, km) => ({ ...at(meters), km });
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`);

test('кілометр між двома стовпчиками, через розрив дороги', () => {
  const found = locate(buildGraph(road), at(3500), [post(1000, 11), post(6000, 16)]);
  assert.equal(found.sure, true);
  near(found.km, 13.5, 0.05);
});

test('кілометр за межами пари стовпчиків', () => {
  const found = locate(buildGraph(road), at(500), [post(1000, 11), post(3000, 13)]);
  near(found.km, 10.5, 0.05);
});

test('відлік у зворотний бік', () => {
  const found = locate(buildGraph(road), at(2000), [post(1000, 20), post(5000, 16)]);
  near(found.km, 19, 0.05);
});

test('один стовпчик дає два варіанти', () => {
  const found = locate(buildGraph(road), at(3000), [post(1000, 11)]);
  assert.equal(found.sure, false);
  near(found.km, 13, 0.05);
  near(found.alternative, 9, 0.05);
});

test('далеко від дороги відповіді немає', () => {
  assert.equal(locate(buildGraph(road), { lat: 50, lon: 30.01 }, [post(1000, 11)]), null);
});

test('точка за кілометром', () => {
  const point = pointBetween(buildGraph(road), post(1000, 11), post(8000, 18), 15);
  near(haversine(point, at(5000)), 0, 60);
});

test('несумісні стовпчики відкидаються', () => {
  assert.equal(pointBetween(buildGraph(road), post(1000, 11), post(2000, 30), 15), null);
});

test('номери трас', () => {
  assert.equal(normalizeRef('m06'), 'М-06');
  assert.equal(normalizeRef('н 11'), 'Н-11');
  assert.equal(normalizeRef('Т-10-12'), 'Т-10-12');
  assert.equal(normalizeRef('E40'), null);
  assert.equal(normalizeRef('М-06"]'), 'М-06');
  assert.equal(roadRef('E40;М-06'), 'М-06');
});

test('кілометр зі стовпчика', () => {
  assert.equal(toPost({ lat: 1, lon: 2, tags: { distance: '12,5' } }).km, 12.5);
  assert.equal(toPost({ lat: 1, lon: 2, tags: {} }), null);
  assert.equal(toPost({ lat: 1, lon: 2, tags: { distance: '5', traffic_sign: 'city_limit' } }), null);
  assert.equal(toPost({ lat: 1, lon: 2, tags: { distance: '5', railway: 'level_crossing' } }), null);
});

test('спрощення лишає кути й потрібні точки', () => {
  const bend = { lat: at(2000).lat, lon: 30.001 };
  assert.deepEqual(simplify([at(0), at(1000), at(3000)], 8), [at(0), at(3000)]);
  assert.deepEqual(simplify([at(0), bend, at(4000)], 8), [at(0), bend, at(4000)]);
  assert.deepEqual(simplify([at(0), at(1000), at(3000)], 8, (p) => p.lat === at(1000).lat), [at(0), at(1000), at(3000)]);
});

test('лінія у файлі розпаковується назад', () => {
  const line = [{ lat: 48.55679, lon: 22.36205 }, { lat: 48.5561, lon: 22.3655 }];
  assert.deepEqual(unpackLine(packLine(line)), line);
});
