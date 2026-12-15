import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, locate, pointBetween, haversine, simplify, closestOnRoad, fillSection, nextPost, distancesFrom, checkKm, locateWith, guessSection } from '../js/geo.js';
import { normalizeRef, roadRef, toPost, packLine, unpackLine } from '../js/data.js';
import { searchRoads } from '../js/data.js';
import { readSaved, addSaved, removeSaved, verdict } from '../js/field.js';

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
  assert.equal(normalizeRef('м-10-01'), 'М-10-01');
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

test('точка притискається до дороги', () => {
  const spot = closestOnRoad(road, { lat: at(1000).lat, lon: 30.0003 });
  near(haversine(spot, at(1000)), 0, 1);
  assert.equal(closestOnRoad(road, { lat: at(1000).lat, lon: 30.01 }), null);
});

test('записані стовпчики: повтор замінює, видалення прибирає', () => {
  const data = new Map();
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  addSaved({ time: 'a', ref: 'М-06', km: 11, ...at(1000) }, store);
  addSaved({ time: 'b', ref: 'М-06', km: 11, ...at(1050) }, store);
  addSaved({ time: 'c', ref: 'М-06', km: 16, ...at(6000) }, store);
  assert.deepEqual(readSaved(store).map((p) => p.time), ['b', 'c']);
  removeSaved('b', store);
  assert.deepEqual(readSaved(store).map((p) => p.time), ['c']);
  data.set('trasa247:mine', 'зіпсовано');
  assert.deepEqual(readSaved(store), []);
});

test('порівняння показу з числом на стовпчику', () => {
  const entry = { ref: 'М-06', km: 803, shown: { ref: 'М-06', km: 802.6, sure: true, alternative: null } };
  assert.equal(verdict(entry), 'Застосунок показував 802.6 км, різниця 0.4 км.');
  assert.match(verdict({ ...entry, shown: null }), /не називав/);
  assert.match(verdict({ ...entry, ref: 'Н-09' }), /іншу трасу/);
});

test('між двома стовпчиками розставляються всі кілометри', async () => {
  const graph = buildGraph(road);
  const { posts, gaps } = await fillSection([post(1000, 11), post(8000, 18)], () => graph, 100, 0);
  assert.deepEqual(posts.map((p) => p.km), [12, 13, 14, 15, 16, 17]);
  near(haversine(posts[3], at(5000)), 0, 60);
  assert.deepEqual(gaps, []);
});

test('помилковий стовпчик пропускається, а недосяжна ділянка названа', async () => {
  const graph = buildGraph(road);
  const wrong = await fillSection([post(1000, 11), post(9000, 12), post(5000, 15)], () => graph, 100, 0);
  assert.deepEqual(wrong.posts.map((p) => p.km), [12, 13, 14]);
  const far = await fillSection([post(1000, 11), post(8000, 90)], () => graph, 40, 0);
  assert.deepEqual(far, { posts: [], gaps: [[11, 90]] });
});

test('пошук траси за номером і назвою', () => {
  const catalog = [{ ref: 'М-06', name: 'Київ — Чоп' }, { ref: 'М-16' }, { ref: 'Т-10-12' }];
  const found = (q) => searchRoads(catalog, q).map((r) => r.ref);
  assert.deepEqual(found('м6'), ['М-06']);
  assert.deepEqual(found('m-06'), ['М-06']);
  assert.deepEqual(found('М'), ['М-06', 'М-16']);
  assert.deepEqual(found('т10'), ['Т-10-12']);
  assert.deepEqual(found('чоп'), ['М-06']);
  assert.deepEqual(found(''), ['М-06', 'М-16', 'Т-10-12']);
  assert.deepEqual(found('н'), []);
});

test('наступний стовпчик залежить від напрямку', () => {
  assert.deepEqual(nextPost(127.4, 1), { post: 128, meters: 600 });
  assert.deepEqual(nextPost(127.4, -1), { post: 127, meters: 400 });
  assert.deepEqual(nextPost(127, -1), { post: 126, meters: 1000 });
});

test('записаний людиною стовпчик переважає карту, а свій переважає спільний', async () => {
  const graph = buildGraph([Array.from({ length: 101 }, (_, i) => ({ lat: 50, lon: 30 + i * 0.001 }))]);
  const at = (lon, km, extra) => ({ lat: 50, lon, km, ...extra });
  const first = async (known) => (await fillSection(known, () => graph)).posts[0].lon;
  const end = at(30.07, 15);
  const map = await first([at(30.0, 10), end]);
  const shared = await first([at(30.0, 10), at(30.002, 10, { shared: true }), end]);
  const own = await first([at(30.0, 10), at(30.002, 10, { shared: true }), at(30.004, 10, { own: true }), end]);
  assert.ok(shared > map && own > shared);
});

test('за крайніми стовпчиками решта траси згенерована, а від неперевіреного ні', async () => {
  // Пряма вздовж паралелі, крок близько 71,5 м.
  const graph = buildGraph([Array.from({ length: 201 }, (_, i) => ({ lat: 50, lon: 30 + i * 0.001 }))]);
  const at = (km, extra = 0) => ({ lat: 50, lon: 30.05 + (km - 10) * 0.013986 + extra, km });
  const { posts } = await fillSection([at(10), at(11)], () => graph);
  assert.deepEqual(posts.map((p) => p.km), [7, 8, 9, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  for (const p of posts) assert.ok(haversine(p, at(p.km)) < 40, `км ${p.km}`);
  // Стовпчики не сходяться з дорогою: напрямок невідомий, нічого не вигадуємо.
  assert.deepEqual((await fillSection([at(10), at(40, -0.4)], () => graph)).posts, []);
});

test('розрив дороги до пів кілометра з\'єднується, довший ні', () => {
  const part = (from) => [{ lat: 50, lon: from }, { lat: 50, lon: from + 0.01 }];
  const joined = (gap) => distancesFrom(buildGraph([part(30), part(30.01 + gap)]), [{ a: '50.0000000,30.0000000', b: '50.0000000,30.0100000', t: 0, len: 715 }]).dist.size;
  assert.equal(joined(0.0049), 4);
  assert.equal(joined(0.009), 2);
});

test('число, що сходиться із сусідами, не викликає попередження', () => {
  const graph = buildGraph(road);
  assert.equal(checkKm(graph, at(3000), 13, [post(1000, 11), post(6000, 16)]), null);
  assert.equal(checkKm(graph, at(3000), 13, []), null);
});

test('хибне число: називаємо кілометр, що пасує сусідам', () => {
  const doubt = checkKm(buildGraph(road), at(3000), 11, [post(1000, 11), post(6000, 16)]);
  assert.deepEqual(doubt.expected, [13]);
  assert.equal(doubt.post.km, 11);
  near(doubt.meters, 2000, 20);
});

test('з одним сусідом пасують два числа', () => {
  assert.deepEqual(checkKm(buildGraph(road), at(3000), 20, [post(1000, 11)]).expected, [9, 13]);
});

test('один раніше записаний хибний стовпчик не переважує кількох правильних', () => {
  const posts = [post(2900, 11), post(1000, 11), post(6000, 16), post(8000, 18)];
  assert.equal(checkKm(buildGraph(road), at(3000), 13, posts), null);
});

test('коли двоє сусідів суперечать, числа не пропонуємо', () => {
  const doubt = checkKm(buildGraph(road), at(3000), 13, [post(2900, 11), post(1000, 11)]);
  assert.deepEqual(doubt.expected, []);
  assert.equal(doubt.post.km, 11);
});

test('напрямок відліку беремо зі згенерованих стовпчиків, коли відомих замало', () => {
  const graph = buildGraph(road);
  const made = [post(2000, 12), post(3000, 13)];
  const found = locateWith(graph, at(2500), [post(1000, 11)], made);
  assert.equal(found.sure, true);
  near(found.km, 12.5, 0.05);
  assert.equal(locateWith(graph, at(2500), [post(1000, 11)]).sure, false);
});

// Пряма дорога вздовж паралелі завдовжки близько 100 км: градус довготи на 50° ≈ 71,47 км.
const PER_KM = 1 / 71.47;
const straight = Array.from({ length: 141 }, (_, i) => ({ lat: 50, lon: 30 + i * 0.01 }));

test('орієнтовні стовпчики лічаться від початку траси', () => {
  const graph = buildGraph([straight]);
  const posts = guessSection(graph, { lat: 50, lon: 30 });
  const km = (n) => posts.find((p) => p.km === n);
  assert.equal(posts[0].km, 0);
  assert.ok(posts.length >= 100 && posts.length <= 101);
  assert.ok(Math.abs(km(50).lon - (30 + 50 * PER_KM)) < 0.001);
  // Початок із другого кінця дає стовпчики в зворотний бік.
  const back = guessSection(graph, { lat: 50, lon: 31.4 });
  assert.ok(Math.abs(back.find((p) => p.km === 10).lon - (31.4 - 10 * PER_KM)) < 0.001);
});

test('один відомий стовпчик задає напрямок і зсув орієнтовних', () => {
  const graph = buildGraph([straight]);
  // Початок указали зі східного кінця, а відомий стовпчик 20 стоїть за 20 км від західного.
  const anchor = { lat: 50, lon: 30 + 20 * PER_KM, km: 20 };
  const posts = guessSection(graph, { lat: 50, lon: 31.4 }, anchor);
  assert.ok(Math.abs(posts.find((p) => p.km === 70).lon - (30 + 70 * PER_KM)) < 0.001);
  assert.ok(!posts.some((p) => p.km === 20), 'на місці відомого стовпчика орієнтовного немає');
  // Відомий стовпчик може зсунути відлік: тут перший кілометр дороги — це 5-й.
  const shifted = guessSection(graph, { lat: 50, lon: 30 }, { lat: 50, lon: 30 + 20 * PER_KM, km: 25 });
  assert.equal(shifted[0].km, 5);
  assert.ok(Math.abs(shifted.find((p) => p.km === 30).lon - (30 + 25 * PER_KM)) < 0.001);
});

test('на розірваній дорозі розмітка лягає на частину з відомим стовпчиком', () => {
  // Дві частини дороги з розривом у 2 км, початок указано на першій, а відомий стовпчик на другій.
  const graph = buildGraph([straight.slice(0, 30), straight.slice(60)]);
  const posts = guessSection(graph, { lat: 50, lon: 30 }, { lat: 50, lon: 30.9, km: 200 });
  assert.ok(posts.length > 30);
  assert.ok(posts.some((p) => p.km === 190) && !posts.some((p) => p.km === 200));
});

test('без дороги орієнтовних стовпчиків немає', () => {
  assert.deepEqual(guessSection(buildGraph([])), []);
});
