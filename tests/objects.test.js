import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { merge, toCameras, toCrossings } from '../scripts/build-objects.mjs';

// Дорога на північ: курс 0 за напрямком лінії, 180 назустріч.
const road = (tags = {}, id = 100) => ({
  type: 'way', id, nodes: [1, 2, 3],
  geometry: [{ lat: 50, lon: 30 }, { lat: 50.001, lon: 30 }, { lat: 50.002, lon: 30 }],
  tags: { highway: 'primary', ref: 'М-06', ...tags },
});
const camera = (tags = {}, extra = {}) => ({ type: 'node', id: 2, lat: 50.001, lon: 30, tags: { highway: 'speed_camera', ...tags }, ...extra });
const cam = (tags, roadTags) => toCameras([camera(tags), road(roadTags)])[0];

test('напрямок камери береться з дороги', () => {
  assert.deepEqual(cam().b, [0, 180]);
  assert.deepEqual(cam({ direction: 'forward' }).b, [0]);
  assert.deepEqual(cam({ direction: 'backward' }).b, [180]);
  assert.deepEqual(cam({ direction: '180' }).b, [0, 180]);
  assert.deepEqual(cam({ direction: 'backward' }, { oneway: 'yes' }).b, [0]);
  assert.deepEqual(cam({}, { oneway: '-1' }).b, [180]);
  assert.deepEqual(cam().r, ['М-06']);
});

test('обмеження лише коли камера й дорога згодні', () => {
  assert.equal(cam({ maxspeed: '50' }, { maxspeed: 'UA:urban' }).v, 50);
  assert.equal(cam({ maxspeed: '50' }, { maxspeed: '90' }).v, undefined);
  assert.equal(cam({ maxspeed: '50' }).v, undefined);
  assert.equal(cam({ maxspeed: '50' }, { maxspeed: '50', 'maxspeed:conditional': '30 @ (07:00-19:00)' }).v, undefined);
});

test('камера поруч із дорогою прив’язується до неї, без дороги й у Криму відкидається', () => {
  const aside = camera({}, { id: 9, lon: 30.0003 });
  assert.deepEqual(toCameras([aside, road()])[0].b, [0, 180]);
  assert.deepEqual(toCameras([camera({}, { id: 9, lon: 30.01 }), road()]), []);
  assert.deepEqual(toCameras([camera(), road()], new Set([2])), []);
});

test('переїзд: лише чинна колія на дорозі загального користування', () => {
  const node = { type: 'node', id: 2, lat: 50.001, lon: 30 };
  const rail = (tags) => ({ type: 'way', id: 200, nodes: [2], geometry: [{ lat: 50.001, lon: 30 }], tags: { railway: 'rail', ...tags } });
  const count = (roadTags, railTags) => toCrossings([node, road(roadTags), rail(railTags)]).length;
  assert.equal(count(), 1);
  assert.equal(count({ highway: 'residential', ref: 'О-01-01-01' }), 1);
  assert.equal(count({ highway: 'residential', ref: undefined }), 0);
  assert.equal(count({ highway: 'service' }), 0);
  assert.equal(count({}, { service: 'spur' }), 0);
  assert.equal(count({}, { usage: 'industrial' }), 0);
  assert.equal(count({}, { railway: 'disused' }), 0);
});

test('близькі точки одного напрямку зливаються, зустрічні ні', () => {
  const at = (lat, b, v) => ({ t: 'cam', lat, lon: 30, b, r: [], ...(v && { v }) });
  assert.equal(merge([at(50, [0], 50), at(50.0002, [5], 50)]).length, 1);
  assert.equal(merge([at(50, [0], 50), at(50.0002, [5], 70)])[0].v, undefined);
  assert.equal(merge([at(50, [0]), at(50.0002, [180])]).length, 2);
  assert.equal(merge([at(50, [0]), at(50.002, [0])]).length, 2);
});

test('зібраний файл: відомі типи, напрямки, без Криму', async () => {
  const { objects } = JSON.parse(await readFile(new URL('../data/objects.json', import.meta.url), 'utf8'));
  assert.ok(objects.filter((o) => o.t === 'cam').length >= 200);
  assert.ok(objects.filter((o) => o.t === 'rail').length >= 1000);
  for (const o of objects) {
    assert.ok(['cam', 'rail'].includes(o.t));
    assert.ok(o.lat > 44 && o.lat < 52.5 && o.lon > 22 && o.lon < 40.3);
    // Південний берег і центр Криму: там об'єктів бути не повинно.
    assert.ok(!(o.lat < 45.3 && o.lon > 33.3 && o.lon < 36.5), `${o.lat},${o.lon}`);
    assert.ok(o.b.length >= 1 && o.b.every((b) => b >= 0 && b < 360));
  }
});
