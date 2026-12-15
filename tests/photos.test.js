// Фото стовпчика: приймається лише JPEG, видно всім лише після схвалення, зникає разом зі стовпчиком.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { openDb } from '../server/db.mjs';
import { serve } from '../server/http.mjs';
import { localDb } from '../server/local.mjs';

const { limits } = worker;
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const newEnv = () => ({ DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE });

async function raw(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1', headers = {} } = {}) {
  const all = { 'cf-connecting-ip': ip, ...headers };
  if (origin) all.origin = origin;
  if (key) all.authorization = `Bearer ${key}`;
  return worker.fetch(new Request(`https://api.example${path}`, { method, headers: all, body }), env);
}
async function call(env, path, options = {}) {
  const response = await raw(env, path, { ...options, body: options.body && JSON.stringify(options.body) });
  return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
}

// Найпростіший «JPEG»: сервер дивиться лише на перші байти й розмір, зображення не розбирає.
function jpeg(size = 2000, seed = 1) {
  const bytes = new Uint8Array(size).map((_, i) => (i * 31 + seed) & 255);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  bytes.set([0xff, 0xd9], size - 2);
  return bytes;
}
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

const post = { ref: 'М-06', km: 773, lat: 48.4546, lon: 22.694 };
const near = '/posts?lat=48.5&lon=22.7&ref=%D0%9C-06';
const submit = (env, body, extra) => call(env, '/posts', { method: 'POST', body, ...extra });
const pending = async (env) => (await call(env, '/admin/pending', { key: KEY })).data.posts;
const approve = async (env, ids) => call(env, '/admin/approve', { method: 'POST', key: KEY, body: { ids } });
const stored = async (env) => (await env.DB.prepare('SELECT count(*) AS n FROM photos').first()).n;

test('JPEG приймається разом зі стовпчиком, а всім видно лише після схвалення', async () => {
  const env = newEnv();
  const photo = jpeg(5000);
  const sent = await submit(env, { ...post, photo: base64(photo) });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.photo, 'saved');
  const [waiting] = await pending(env);
  assert.equal(waiting.photo, true);

  // Поки стовпчик чекає, фото бачить лише адмін.
  assert.equal((await raw(env, `/posts/photo?id=${waiting.id}`)).status, 404);
  assert.equal((await raw(env, `/posts/photo?id=${waiting.id}`, { key: KEY })).status, 404);
  const own = await raw(env, `/admin/photo?id=${waiting.id}`, { key: KEY });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await own.arrayBuffer()), photo);
  assert.equal((await raw(env, `/admin/photo?id=${waiting.id}`)).status, 401);

  await approve(env, [waiting.id]);
  const [shown] = (await call(env, near)).data.posts;
  assert.deepEqual(shown, { ...post, photo: waiting.id });
  const response = await raw(env, `/posts/photo?id=${shown.photo}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(response.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(response.headers.get('access-control-allow-origin'), SITE);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), photo);
  // Чужий сайт і запит без Origin фото не отримують.
  assert.equal((await raw(env, `/posts/photo?id=${shown.photo}`, { origin: 'https://other.example' })).status, 403);
  assert.equal((await raw(env, `/posts/photo?id=${shown.photo}`, { origin: null })).status, 403);
  assert.equal((await raw(env, `/posts/photo?id=${shown.photo}`, { method: 'POST' })).status, 405);
  for (const id of ['', '0', 'abc', '1e3', '-1', '99999']) assert.equal((await raw(env, `/posts/photo?id=${id}`)).status, 404, id);
});

test('стовпчик без фото відповідає як раніше', async () => {
  const env = newEnv();
  const sent = await submit(env, post);
  assert.deepEqual(sent.data, { ok: true });
  await approve(env, (await pending(env)).map((p) => p.id));
  assert.deepEqual((await call(env, near)).data.posts, [post]);
  assert.equal((await call(env, '/posts?ref=%D0%9C-06&km=770')).data.posts[0].photo, undefined);
});

test('не JPEG, зіпсоване й завелике фото відхиляються, і стовпчик тоді не записується', async () => {
  const env = newEnv();
  const png = jpeg(3000);
  png.set([0x89, 0x50, 0x4e, 0x47]);
  const html = base64(new TextEncoder().encode('<html><script>alert(1)</script></html>'));
  for (const bad of [base64(png), html, 'не base64!', 'AAA', '', 12345, { data: base64(jpeg()) }, ['x'], base64(jpeg(400 * 1024 + 1)), 'data:image/png;base64,' + base64(jpeg())]) {
    const { status, data } = await submit(env, { ...post, photo: bad });
    assert.equal(status, 400, String(bad).slice(0, 30));
    assert.equal(data.badPhoto, true);
  }
  assert.deepEqual(await pending(env), []);
  assert.equal(await stored(env), 0);
  // Рівно 400 КБ і data:-адреса з канви приймаються.
  assert.equal((await submit(env, { ...post, photo: base64(jpeg(400 * 1024)) })).data.photo, 'saved');
  assert.equal((await submit(env, { ...post, km: 774, photo: 'data:image/jpeg;base64,' + base64(jpeg()) })).data.photo, 'saved');
  // Тіло понад межу відхиляється ще до читання.
  const huge = await raw(env, '/posts', { method: 'POST', body: '{}', headers: { 'content-length': String(worker.postBody + 1) } });
  assert.equal(huge.status, 413);
  assert.equal((await huge.json()).badPhoto, true);
});

test('фото зникає разом із відхиленим чи прибраним стовпчиком', async () => {
  const env = newEnv();
  await submit(env, { ...post, photo: base64(jpeg()) });
  await submit(env, { ...post, km: 500, lat: 50.3, lon: 28.6, photo: base64(jpeg()) });
  const [first, second] = await pending(env);
  assert.equal(await stored(env), 2);

  await call(env, '/admin/delete', { method: 'POST', key: KEY, body: { ids: [first.id] } });
  assert.equal((await raw(env, `/admin/photo?id=${first.id}`, { key: KEY })).status, 404);
  assert.equal(await stored(env), 1);

  // Схвалений стовпчик, прибраний через скаргу.
  await approve(env, [second.id]);
  assert.equal((await raw(env, `/posts/photo?id=${second.id}`)).status, 200);
  const report = { ref: second.ref, km: second.km, lat: second.lat, lon: second.lon, kind: 'number', source: 'shared' };
  await call(env, '/reports', { method: 'POST', body: report });
  const { reports } = (await call(env, '/admin/reports', { key: KEY })).data;
  await call(env, '/admin/report', { method: 'POST', key: KEY, body: { id: reports[0].id, remove: true } });
  assert.equal((await raw(env, `/posts/photo?id=${second.id}`)).status, 404);
  assert.equal(await stored(env), 0);
});

test('до вже відомого стовпчика фото не додається', async () => {
  const env = newEnv();
  await submit(env, post);
  const again = await submit(env, { ...post, photo: base64(jpeg()) }, { ip: '10.9.9.9' });
  assert.deepEqual(again.data, { ok: true, known: true, photo: 'known' });
  assert.equal(await stored(env), 0);
  assert.equal((await pending(env))[0].photo, undefined);
});

test('надто багато фото за добу: стовпчик записується, але без фото', async () => {
  const env = newEnv();
  for (let i = 0; i < limits.photo; i++) assert.equal((await submit(env, { ...post, km: i, photo: base64(jpeg()) })).data.photo, 'saved');
  const over = await submit(env, { ...post, km: 900, photo: base64(jpeg()) });
  assert.equal(over.status, 200);
  assert.equal(over.data.photo, 'limit');
  assert.equal((await pending(env)).length, limits.photo + 1);
  // Інша адреса ще може, доки не вичерпано спільну межу.
  for (let i = limits.photo; i < limits.photos; i++) {
    assert.equal((await submit(env, { ...post, km: 1000 + i, photo: base64(jpeg()) }, { ip: `10.3.${i >> 8}.${i & 255}` })).data.photo, 'saved');
  }
  assert.equal((await submit(env, { ...post, km: 1999, photo: base64(jpeg()) }, { ip: '10.4.0.1' })).data.photo, 'limit');
  assert.equal(await stored(env), limits.photos);
});

test('перегляди фото з однієї адреси обмежені', async () => {
  const env = newEnv();
  for (let i = 0; i < limits.view; i++) assert.equal((await raw(env, '/posts/photo?id=1')).status, 404);
  assert.equal((await raw(env, '/posts/photo?id=1')).status, 429);
  // Межа фото не з'їдає межу читання стовпчиків.
  assert.equal((await call(env, near)).status, 200);
});

test('без таблиці photos сервер працює, лише фото вимкнені', async () => {
  const env = newEnv();
  env.DB.exec('DROP TABLE photos');
  const sent = await submit(env, { ...post, photo: base64(jpeg()) });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.photo, 'off');
  const list = await pending(env);
  assert.equal(list.length, 1);
  assert.equal(list[0].photo, undefined);
  assert.equal((await raw(env, `/admin/photo?id=${list[0].id}`, { key: KEY })).status, 404);
  await approve(env, [list[0].id]);
  assert.deepEqual((await call(env, near)).data.posts, [post]);
  assert.equal((await raw(env, `/posts/photo?id=${list[0].id}`)).status, 404);
  assert.equal((await call(env, '/admin/delete', { method: 'POST', key: KEY, body: { ids: [list[0].id] } })).status, 200);
  assert.equal((await call(env, '/admin/auto', { key: KEY })).status, 200);
});

test('справжній сервер приймає стовпчик із фото понад звичайну межу тіла', async (t) => {
  const db = openDb();
  const server = serve({ DB: db, SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE }, 'https://api.site.example');
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const photo = jpeg(300 * 1024);
  const sent = await fetch(`${base}/posts`, { method: 'POST', headers: { origin: SITE }, body: JSON.stringify({ ...post, photo: base64(photo) }) });
  assert.equal(sent.status, 200);
  assert.equal((await sent.json()).photo, 'saved');
  const { data } = await db.prepare('SELECT data FROM photos').first();
  assert.deepEqual(new Uint8Array(data), photo);
});
