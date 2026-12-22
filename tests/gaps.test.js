import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { roadGaps, roadLength } from '../js/gaps.js';
import { unpackLine } from '../js/data.js';

// Пряма дорога на північ: точка на кожен кілометр.
const LAT = 1 / 111.195;
const point = (km) => ({ lat: 49 + km * LAT, lon: 30 });
const road = (length) => [Array.from({ length: length + 1 }, (_, km) => point(km))];
const posts = (...kms) => kms.map((km) => ({ ...point(km), km }));
const near = (value, expected, by = 2) => assert.ok(Math.abs(value - expected) <= by, `${value} ≈ ${expected}`);

test('траса, де відомих стовпчиків менше двох, це суцільна прогалина', () => {
  for (const known of [[], posts(10), [...posts(10), ...posts(10)]]) {
    const gaps = roadGaps(road(100), known, 100);
    assert.equal(gaps.km, 100);
    assert.equal(gaps.span, null);
    assert.equal(gaps.parts.none.length, 1);
    assert.equal(gaps.parts.covered.length + gaps.parts.far.length, 0);
  }
});

test('ділянка далі 20 км від стовпчиків: довжина, межі й місце на карті', () => {
  const gaps = roadGaps(road(200), posts(10, 110, 190), 200);
  near(gaps.km, 100); // 30–90 і 130–170
  assert.deepEqual(gaps.span, { low: 10, high: 110 });
  assert.equal(gaps.parts.far.length, 2);
  const lats = gaps.focus.map((p) => p.lat);
  near((Math.min(...lats) - 49) / LAT, 10);
  near((Math.max(...lats) - 49) / LAT, 110);
});

test('прогалина на краю траси', () => {
  assert.deepEqual(roadGaps(road(150), posts(100, 120), 150).span, { low: null, high: 100 });
  assert.deepEqual(roadGaps(road(150), posts(5, 20), 150).span, { low: 20, high: null });
});

test('покрита траса прогалин не має', () => {
  const gaps = roadGaps(road(60), posts(10, 30, 50), 60);
  assert.deepEqual([gaps.km, gaps.span, gaps.parts.far.length], [0, null, 0]);
});

test('дві проїзні частини не подвоюють довжину', () => {
  const [line] = road(50);
  near(roadLength([line, line.map((p) => ({ ...p, lon: p.lon + 0.0002 })).reverse()]), 50);
  assert.equal(roadLength([]), 0);
});

test('справжні дані: на М-03 є і покриті ділянки, і прогалини', async () => {
  const read = async (name) => JSON.parse(await readFile(new URL(`../data/${name}`, import.meta.url), 'utf8'));
  const [{ roads }, { posts: all }, { roads: starts }] = await Promise.all(['roads.json', 'posts.json', 'guess.json'].map(read));
  const gaps = roadGaps(roads['М-03'].map(unpackLine), all.filter((p) => p.ref === 'М-03'), starts['М-03'][2]);
  assert.ok(gaps.km > 0 && gaps.km < starts['М-03'][2]);
  assert.ok(gaps.parts.far.length && gaps.parts.covered.length);
});
