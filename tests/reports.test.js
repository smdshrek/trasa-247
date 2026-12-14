import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';

const API = 'https://api.example';
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const newEnv = () => ({ DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE });

async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1' } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(new Request(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: response.status, data };
}
const post = (env, path, body, extra) => call(env, path, { method: 'POST', body, ...extra });
const admin = (env, path, body) => call(env, path, { method: body ? 'POST' : 'GET', body, origin: API, key: KEY });

const report = { ref: 'М-06', km: 773, lat: 48.4546, lon: 22.694, kind: 'missing', source: 'shared' };
const listed = async (env) => (await admin(env, '/admin/reports')).data.reports;

test('однакові скарги з однієї адреси не множаться, з різних рахуються разом', async () => {
  const env = newEnv();
  for (const ip of ['10.0.0.1', '10.0.0.1', '10.0.0.2']) assert.equal((await post(env, '/reports', report, { ip })).status, 200);
  const [only, ...rest] = await listed(env);
  assert.equal(rest.length, 0);
  assert.equal(only.n, 2);
  assert.equal(only.postId, undefined);
});

test('скарга приймається лише з нашого сайту й зі зрозумілими даними', async () => {
  const env = newEnv();
  assert.equal((await post(env, '/reports', report, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/reports')).status, 405);
  for (const wrong of [{ kind: '<b>' }, { source: 'own' }, { ref: 'xx' }, { km: '773' }, { lat: 10 }]) {
    assert.equal((await post(env, '/reports', { ...report, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await listed(env)).length, 0);
});

test('кількість скарг з адреси за добу обмежена', async () => {
  const env = newEnv();
  for (let i = 0; i < worker.limits.report; i++) assert.equal((await post(env, '/reports', { ...report, km: i })).status, 200);
  assert.equal((await post(env, '/reports', { ...report, km: 1999 })).status, 429);
});

test('скарги бачить і закриває лише власник, а заодно прибирає стовпчик зі спільної бази', async () => {
  const env = newEnv();
  const place = { ref: 'М-06', km: 773, lat: 48.4546, lon: 22.694 };
  await post(env, '/posts', place);
  const { data } = await admin(env, '/admin/pending');
  await admin(env, '/admin/approve', { ids: [data.posts[0].id] });
  await post(env, '/reports', report);
  await post(env, '/reports', { ...report, kind: 'number' });

  assert.equal((await call(env, '/admin/reports', { origin: API })).status, 401);
  const [first, second] = await listed(env);
  assert.ok(first.postId);
  await admin(env, '/admin/report', { id: second.id });
  assert.equal((await listed(env)).length, 1);
  await admin(env, '/admin/report', { id: first.id, remove: true });
  assert.equal((await listed(env)).length, 0);
  assert.equal((await call(env, '/posts?ref=%D0%9C-06&km=773')).data.posts.length, 0);
});
