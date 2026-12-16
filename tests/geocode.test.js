import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanQuery, shape, dedupe, makeGeocoder } from '../server/geocode.js';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';

test('скорочення з адреси прибираються, зайві коми й пробіли теж', () => {
  assert.equal(cleanQuery('вул. Шевченка 5, м. Львів'), 'Шевченка 5, Львів');
  assert.equal(cleanQuery('  Київ,  просп. Перемоги буд. 22а ,'), 'Київ, Перемоги 22а');
  assert.equal(cleanQuery('вул.Шевченка 5'), 'Шевченка 5');
  assert.equal(cleanQuery('Площа Ринок 1'), 'Площа Ринок 1');
  assert.equal(cleanQuery('х'.repeat(300)).length, 120);
});

const house = { lat: '50.4474', lon: '30.5221', category: 'building', addresstype: 'building', name: '', address: { house_number: '22', road: 'вулиця Хрещатик', city: 'Київ', state: 'Київ' } };
const village = { lat: '49.5', lon: '24.1', category: 'place', type: 'village', addresstype: 'village', name: 'Ольшаниця', address: { village: 'Ольшаниця', county: 'Львівський район', state: 'Львівська область' } };
const street = { lat: '49.84', lon: '24.03', category: 'highway', type: 'residential', addresstype: 'road', name: 'вулиця Шевченка', address: { road: 'вулиця Шевченка', city: 'Львів', state: 'Львівська область' } };

test('відповідь Nominatim стає зрозумілою адресою', () => {
  assert.deepEqual(shape(house), { title: 'вулиця Хрещатик, 22', detail: 'Київ', lat: 50.4474, lon: 30.5221, kind: 'house', zoom: 18 });
  assert.deepEqual(shape(village), { title: 'Ольшаниця', detail: 'Львівський район, Львівська область', lat: 49.5, lon: 24.1, kind: 'village', zoom: 14 });
  assert.deepEqual(shape(street), { title: 'вулиця Шевченка', detail: 'Львів, Львівська область', lat: 49.84, lon: 24.03, kind: 'street', zoom: 16 });
  assert.equal(shape({ lat: 'x', lon: '1' }), null);
  assert.equal(shape({ lat: '1', lon: '2', address: {} }), null);
});

test('однакові результати лишаються раз', () => {
  const one = shape(house);
  assert.equal(dedupe([one, { ...one }, shape(village)]).length, 2);
});

// Годинник і пауза підмінені: час іде лише коли просить код.
function lab(answer) {
  const calls = [];
  let time = 1_000_000;
  const pauses = [];
  const geocoder = makeGeocoder({
    base: 'https://geo.example',
    now: () => time,
    pause: async (ms) => {
      pauses.push(ms);
      time += ms;
    },
    fetchImpl: async (url, { headers }) => {
      calls.push({ url: new URL(url), headers });
      return { ok: true, json: async () => (typeof answer === 'function' ? answer(new URL(url)) : answer) };
    },
  });
  return { geocoder, calls, pauses, tick: (ms) => (time += ms) };
}

test('пошук іде в Nominatim з назвою застосунку й українською, лише по Україні', async () => {
  const { geocoder, calls } = lab([house]);
  const list = await geocoder.search('вул. Хрещатик 22, Київ', { near: { lat: 50.4, lon: 30.5 } });
  assert.equal(list[0].title, 'вулиця Хрещатик, 22');
  const { url, headers } = calls[0];
  assert.equal(url.pathname, '/search');
  assert.equal(url.searchParams.get('q'), 'Хрещатик 22, Київ');
  assert.equal(url.searchParams.get('countrycodes'), 'ua');
  assert.equal(url.searchParams.get('accept-language'), 'uk');
  assert.equal(url.searchParams.get('viewbox'), '29,51.4,32,49.4');
  assert.match(headers['user-agent'], /Trasa247/);
});

test('короткий запит не йде нікуди, повторний береться з пам’яті', async () => {
  const { geocoder, calls } = lab([village]);
  assert.deepEqual(await geocoder.search('ab'), []);
  assert.equal(calls.length, 0);
  await geocoder.search('Ольшаниця');
  await geocoder.search('  ольшаниця ');
  assert.equal(calls.length, 1);
  // Добу пам’ять тримає, потім питаємо знову.
});

test('запити до Nominatim йдуть не частіше ніж раз на секунду', async () => {
  const { geocoder, calls, pauses } = lab([village]);
  await Promise.all(['Ольшаниця', 'Вовчухи', 'Брюховичі'].map((q) => geocoder.search(q)));
  assert.equal(calls.length, 3);
  assert.equal(pauses.length, 2);
  assert.ok(pauses.every((ms) => ms >= 1000 - 5));
});

test('надто довга черга отримує «зайнято»', async () => {
  const { geocoder } = lab([village]);
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => geocoder.search(`Село ${i}`)));
  assert.ok(results.some((r) => r.status === 'rejected' && r.reason.name === 'Error' && /зайнятий/.test(r.reason.message)));
  assert.ok(results.some((r) => r.status === 'fulfilled'));
});

test('назва місця за координатами', async () => {
  const { geocoder, calls } = lab({ ...house });
  const place = await geocoder.reverse({ lat: 50.44742, lon: 30.52211 });
  assert.equal(place.title, 'вулиця Хрещатик, 22');
  assert.equal(place.town, 'Київ');
  assert.equal(calls[0].url.pathname, '/reverse');
  assert.equal(calls[0].url.searchParams.get('lat'), '50.44742');
  const lab2 = lab({ error: 'Unable to geocode' });
  assert.equal(await lab2.geocoder.reverse({ lat: 0, lon: 0 }), null);
});

const SITE = 'https://site.example';
const newEnv = (geocoder) => ({ DB: localDb(), SALT: 'test', ALLOWED_ORIGIN: SITE, geocoder });
const call = async (env, path, { origin = SITE, method = 'GET' } = {}) => {
  const headers = { 'cf-connecting-ip': '10.0.0.1', ...(origin && { origin }) };
  const response = await worker.fetch(new Request(`https://api.example${path}`, { method, headers }), env);
  return { status: response.status, data: await response.json().catch(() => null) };
};

test('сервер віддає адреси лише своєму сайту й з обмеженням на добу', async () => {
  const seen = [];
  const env = newEnv({
    search: async (q, options) => (seen.push([q, options]), [shape(house)]),
    reverse: async () => shape(street),
  });
  const ok = await call(env, '/geocode?q=%D0%A5%D1%80%D0%B5%D1%89%D0%B0%D1%82%D0%B8%D0%BA+22&lat=50.4&lon=30.5&lang=uk');
  assert.equal(ok.status, 200);
  assert.equal(ok.data.results[0].title, 'вулиця Хрещатик, 22');
  assert.deepEqual(seen[0][1], { lang: 'uk', near: { lat: 50.4, lon: 30.5 } });
  assert.equal((await call(env, '/reverse?lat=49.84&lon=24.03')).data.place.title, 'вулиця Шевченка');
  assert.equal((await call(env, '/reverse?lat=abc&lon=24')).status, 400);
  assert.equal((await call(env, '/geocode?q=abc', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/geocode?q=abc', { method: 'POST' })).status, 405);
  assert.equal((await call(env, `/geocode?q=${'a'.repeat(250)}`)).status, 400);
});

test('збій чи завантаженість сервісу адрес не валить сервер', async () => {
  const { Busy } = await import('../server/geocode.js');
  assert.equal((await call(newEnv({ search: async () => { throw new Error('boom'); } }), '/geocode?q=abcd')).status, 502);
  assert.equal((await call(newEnv({ search: async () => { throw new Busy('x'); } }), '/geocode?q=abcd')).status, 503);
});

test('денний ліміт пошуку адрес', async () => {
  const env = newEnv({ search: async () => [] });
  const limit = worker.limits.geo;
  let last;
  for (let i = 0; i <= limit; i++) last = await call(env, '/geocode?q=abcd');
  assert.equal(last.status, 429);
});
