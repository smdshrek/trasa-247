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
  return { status: response.status, data: await response.json().catch(() => null) };
}
const send = (env, body, extra) => call(env, '/feedback', { method: 'POST', body, ...extra });
const admin = (env, path, body) => call(env, path, { method: body ? 'POST' : 'GET', body, origin: API, key: KEY });
const listed = async (env) => (await admin(env, '/admin/feedback')).data.messages;

test('повідомлення бачить і видаляє лише власник, повтор не множиться', async () => {
  const env = newEnv();
  for (let i = 0; i < 2; i++) assert.equal((await send(env, { text: ' Дякую! ', contact: '@ivan' })).status, 200);
  assert.equal((await call(env, '/admin/feedback', { origin: API })).status, 401);
  const [only, ...rest] = await listed(env);
  assert.equal(rest.length, 0);
  assert.equal(only.text, 'Дякую!');
  assert.equal(only.contact, '@ivan');
  assert.equal((await admin(env, '/admin/feedback/delete', { id: only.id })).status, 200);
  assert.equal((await listed(env)).length, 0);
});

test('приймається лише з нашого сайту, непорожнє й не задовге', async () => {
  const env = newEnv();
  assert.equal((await send(env, { text: 'так' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/feedback')).status, 405);
  for (const wrong of [{}, { text: '   ' }, { text: 'а'.repeat(2001) }, { text: 'так', contact: 'а'.repeat(101) }]) {
    assert.equal((await send(env, wrong)).status, 400, JSON.stringify(wrong).slice(0, 40));
  }
  assert.equal((await listed(env)).length, 0);
});

test('кількість повідомлень з адреси за добу обмежена', async () => {
  const env = newEnv();
  for (let i = 0; i < worker.limits.feedback; i++) assert.equal((await send(env, { text: `${i}` })).status, 200);
  assert.equal((await send(env, { text: 'ще' })).status, 429);
});
