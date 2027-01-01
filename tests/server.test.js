import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';

const { limits, network } = worker;
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const newEnv = () => ({ DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE });

async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1' } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(
    new Request(`https://api.example${path}`, { method, headers, body: body && JSON.stringify(body) }),
    env,
  );
  return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
}

const post = { ref: 'М-06', km: 773, lat: 48.4546, lon: 22.694 };
const near = '/posts?lat=48.5&lon=22.7&ref=%D0%9C-06';
const submit = (env, body = post, extra) => call(env, '/posts', { method: 'POST', body, ...extra });

async function approveAll(env) {
  const { data } = await call(env, '/admin/pending', { key: KEY });
  await call(env, '/admin/approve', { method: 'POST', key: KEY, body: { ids: data.posts.map((p) => p.id) } });
}

test('новий стовпчик бачать усі лише після схвалення', async () => {
  const env = newEnv();
  assert.equal((await submit(env)).status, 200);
  assert.deepEqual((await call(env, near)).data.posts, []);
  await approveAll(env);
  const { status, data, headers } = await call(env, near);
  assert.equal(status, 200);
  assert.deepEqual(data.posts, [post]);
  assert.equal(headers.get('access-control-allow-origin'), SITE);
});

test('той самий стовпчик удруге не записується', async () => {
  const env = newEnv();
  await submit(env);
  assert.equal((await submit(env, { ...post, lat: post.lat + 0.0005 })).data.known, true);
  assert.equal((await call(env, '/admin/export', { key: KEY })).data.posts.length, 1);
});

test('далекі стовпчики не віддаються, а всю базу запитати нема як', async () => {
  const env = newEnv();
  await submit(env);
  await submit(env, { ref: 'М-06', km: 500, lat: 50.3, lon: 28.6 });
  await approveAll(env);
  assert.equal((await call(env, near)).data.posts.length, 1);
  assert.equal((await call(env, '/posts?ref=%D0%9C-06&km=520')).data.posts.length, 1);
  assert.equal((await call(env, '/posts')).status, 400);
  assert.equal((await call(env, '/posts?ref=%D0%9C-06')).status, 400);
});

test('чужий сайт і невірні дані відхиляються', async () => {
  const env = newEnv();
  assert.equal((await call(env, near, { origin: 'https://other.example' })).status, 403);
  assert.equal((await call(env, near, { origin: null })).status, 403);
  for (const bad of [{ ...post, ref: '<b>' }, { ...post, km: -1 }, { ...post, km: '773' }, { ...post, lat: 10 }, null]) {
    assert.equal((await submit(env, bad)).status, 400);
  }
});

test('схвалювати й бачити чергу може лише власник', async () => {
  const env = newEnv();
  await submit(env);
  assert.equal((await call(env, '/admin/pending')).status, 401);
  assert.equal((await call(env, '/admin/export', { key: 'wrong' })).status, 401);
  assert.equal((await call(env, '/admin/approve', { method: 'POST', body: { ids: [1] } })).status, 401);
  // Без заданого ключа скриня власника зачинена для всіх.
  assert.equal((await call({ ...env, ADMIN_KEY: '' }, '/admin/pending', { key: '' })).status, 401);
});

test('підбір ключа зупиняється, навіть якщо далі ключ правильний', async () => {
  const env = newEnv();
  let last;
  for (let i = 0; i < limits.denied; i++) last = await call(env, '/admin/pending', { key: 'guess' });
  assert.equal(last.status, 401);
  assert.equal((await call(env, '/admin/pending', { key: 'guess' })).status, 429);
  assert.equal((await call(env, '/admin/pending', { key: KEY })).status, 429);
  assert.equal((await call(env, '/admin/pending', { key: KEY, ip: '10.0.0.9' })).status, 200);
});

test('надмірні запити з однієї адреси й від усіх разом зупиняються', async () => {
  const env = newEnv();
  let last;
  for (let i = 0; i <= limits.write; i++) last = await submit(env, { ...post, km: i });
  assert.equal(last.status, 429);
  assert.equal((await call(env, near, { ip: '10.0.0.3' })).status, 200);
  for (let i = limits.write; i < limits.total; i++) await submit(env, { ...post, km: 100 + i }, { ip: `10.1.${i >> 8}.${i & 255}` });
  assert.equal((await submit(env, { ...post, km: 1999 }, { ip: '10.2.0.1' })).status, 429);
});

test('відхилене вдруге в чергу не потрапляє', async () => {
  const env = newEnv();
  await submit(env);
  const { data } = await call(env, '/admin/pending', { key: KEY });
  assert.equal(data.posts[0].sender.length, 6);
  await call(env, '/admin/delete', { method: 'POST', key: KEY, body: { ids: [data.posts[0].id] } });
  assert.equal((await submit(env)).data.known, true);
  assert.deepEqual((await call(env, '/admin/pending', { key: KEY })).data.posts, []);
  assert.deepEqual((await call(env, near)).data.posts, []);
});

test('власник бачить, що такий кілометр уже є деінде, і може прибрати схвалене', async () => {
  const env = newEnv();
  await submit(env);
  await approveAll(env);
  await submit(env, { ...post, lat: post.lat + 0.02 });
  const { data } = await call(env, '/admin/pending', { key: KEY });
  assert.ok(data.posts[0].twin > 2000);
  const approved = await call(env, '/admin/approved?ref=%D0%9C-06', { key: KEY });
  await call(env, '/admin/delete', { method: 'POST', key: KEY, body: { ids: [approved.data.posts[0].id] } });
  assert.deepEqual((await call(env, near)).data.posts, []);
});

test('число, що не сходиться з відомими сусідами, позначається як можливо невірне', async () => {
  const env = newEnv();
  // Відомі 100 і 120 км: приблизно 20 км між ними по прямій на північ.
  await submit(env, { ref: 'М-06', km: 100, lat: 48.0, lon: 23.0 });
  await submit(env, { ref: 'М-06', km: 120, lat: 48.18, lon: 23.0 });
  await approveAll(env);
  // Посередині між ними мало б бути близько 110, а подано 150.
  await submit(env, { ref: 'М-06', km: 150, lat: 48.09, lon: 23.0 }, { ip: '10.0.0.2' });
  await submit(env, { ref: 'М-06', km: 110, lat: 48.09, lon: 23.001 }, { ip: '10.0.0.3' });
  const { data } = await call(env, '/admin/pending', { key: KEY });
  const wrong = data.posts.find((p) => p.km === 150);
  const right = data.posts.find((p) => p.km === 110);
  assert.ok(wrong.doubt, 'сто п’ятдесятий позначено');
  assert.ok(Math.abs(wrong.doubt.expected - 110) < 2, 'очікується близько 110');
  assert.equal(right.doubt, undefined);
});

test('адреси IPv6 однієї мережі рахуються разом', () => {
  assert.equal(network('2001:db8:1:200:aaaa::1'), network('2001:db8:1:2ff::ffff'));
  assert.notEqual(network('2001:db8:1:200::1'), network('2001:db8:1:300::1'));
  assert.equal(network('10.1.2.3'), '10.1.2.3');
});

test('заправку бачать усі лише після схвалення, а повтор не записується', async () => {
  const env = newEnv();
  const station = { lat: 48.4546, lon: 22.694, name: 'ОККО\n  біля мосту' };
  const add = (body, extra) => call(env, '/fuel', { method: 'POST', body, ...extra });
  const around = () => call(env, '/fuel?lat=48.45&lon=22.69');
  assert.equal((await add(station)).status, 200);
  assert.deepEqual((await around()).data.stations, []);
  assert.equal((await add({ ...station, lat: station.lat + 0.0004 })).data.known, true);
  const queue = (await call(env, '/admin/fuel', { key: KEY })).data.stations;
  assert.equal(queue.length, 1);
  assert.equal((await call(env, '/admin/stats', { key: KEY })).data.counts.fuel, 1);
  await call(env, '/admin/fuel/approve', { method: 'POST', key: KEY, body: { ids: [queue[0].id] } });
  assert.deepEqual((await around()).data.stations, [{ lat: station.lat, lon: station.lon, name: 'ОККО біля мосту' }]);
  assert.deepEqual((await call(env, '/fuel?lat=50.4&lon=30.5')).data.stations, []);
  await call(env, '/admin/fuel/delete', { method: 'POST', key: KEY, body: { ids: [queue[0].id] } });
  assert.deepEqual((await around()).data.stations, []);
});

test('заправки: чужий сайт, погані дані й межа на адресу', async () => {
  const env = newEnv();
  const add = (body, extra) => call(env, '/fuel', { method: 'POST', body, ...extra });
  assert.equal((await add({ lat: 48.5, lon: 22.7, name: '' }, { origin: 'https://other.example' })).status, 403);
  for (const bad of [null, { lat: 10, lon: 22.7 }, { lat: '48.5', lon: 22.7 }, { lat: 48.5, lon: 22.7, name: 'я'.repeat(61) }]) {
    assert.equal((await add(bad)).status, 400);
  }
  assert.equal((await call(env, '/fuel')).status, 400);
  let last;
  for (let i = 0; i <= limits.fuel; i++) last = await add({ lat: 49 + i / 100, lon: 30, name: '' });
  assert.equal(last.status, 429);
  assert.equal((await call(env, '/admin/fuel')).status, 401);
});

test('знак бачать усі після схвалення, а поруч можна додати лише інший', async () => {
  const env = newEnv();
  const sign = { lat: 48.4546, lon: 22.694, code: '5.49', name: 'Страбичово' };
  const add = (body) => call(env, '/signs', { method: 'POST', body });
  const around = async () => (await call(env, '/signs?lat=48.45&lon=22.69')).data.signs;
  assert.equal((await add(sign)).status, 200);
  assert.equal((await add(sign)).data.known, true);
  assert.equal((await add({ ...sign, code: '3.29-050', name: '' })).data.known, undefined);
  assert.deepEqual(await around(), []);
  const queue = (await call(env, '/admin/signs', { key: KEY })).data.signs;
  assert.equal(queue.length, 2);
  assert.equal((await call(env, '/admin/stats', { key: KEY })).data.counts.signs, 2);
  await call(env, '/admin/signs/approve', { method: 'POST', key: KEY, body: { ids: [queue.find((s) => s.code === '5.49').id] } });
  assert.deepEqual(await around(), [{ code: '5.49', lat: sign.lat, lon: sign.lon, name: 'Страбичово' }]);
  // Зустрічний такий самий знак поруч це інший знак, а курс віддається разом зі знаком.
  const limit = { ...sign, code: '3.29-070', name: '' };
  assert.equal((await add({ ...limit, course: 90 })).data.known, undefined);
  assert.equal((await add({ ...limit, course: 100 })).data.known, true);
  assert.equal((await add({ ...limit, course: 270 })).data.known, undefined);
  const east = (await call(env, '/admin/signs', { key: KEY })).data.signs.find((s) => s.course === 90);
  await call(env, '/admin/signs/approve', { method: 'POST', key: KEY, body: { ids: [east.id] } });
  assert.ok((await around()).some((s) => s.code === '3.29-070' && s.course === 90));
  // Початок пункту приносить із собою кінець для зустрічного напрямку, і навпаки не дублює.
  const town = { ...sign, code: '5.51', lat: sign.lat + 0.01, name: 'Пара' };
  await add({ ...town, course: 10 });
  const pair = (await call(env, '/admin/signs', { key: KEY })).data.signs.filter((s) => s.name === 'Пара');
  assert.deepEqual(pair.map((s) => `${s.code} ${s.course}`).sort(), ['5.51 10', '5.52 190']);
  assert.equal((await add({ ...town, code: '5.52', course: 190 })).data.known, true);
  for (const bad of [{ ...sign, course: 360 }, { ...sign, course: 'N' }, { ...sign, code: '../x' }, { ...sign, lat: 10 }, { ...sign, name: 'я'.repeat(61) }]) assert.equal((await add(bad)).status, 400);
});
