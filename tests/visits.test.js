import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';
import { KEEP_DAYS, NEW_VISITORS_PER_ADDRESS, purge, stats } from '../server/visits.js';
import { due } from '../js/visit.js';

const API = 'https://api.example';
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const PHONE = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36';
const DEVICE = 'a'.repeat(32);
const newEnv = () => ({ DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE });
const point = { lat: 48.45461, lon: 22.69402, ref: 'М-06', km: 773.2, accuracy: 8, mode: 'drive' };

async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1', agent = PHONE } = {}) {
  const headers = { 'cf-connecting-ip': ip, 'cf-ipcountry': 'UA', 'user-agent': agent };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(new Request(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
  return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
}
const visit = (env, body = {}, extra) => call(env, '/visit', { method: 'POST', body, ...extra });
const admin = (env, path, body) => call(env, path, { method: body ? 'POST' : 'GET', body, origin: API, key: KEY });
const visitors = async (env) => (await admin(env, '/admin/visitors')).data.visitors;
const rows = async (env, table) => (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;

test('без згоди записується лише візит: ні місця, ні адреси, ні повного User-Agent', async () => {
  const env = newEnv();
  assert.equal((await visit(env, { point })).status, 200);
  await visit(env);
  const [only, ...rest] = await visitors(env);
  assert.equal(rest.length, 0);
  assert.deepEqual([only.email, only.device, only.browser, only.country, only.consent, only.visits, only.points, only.lat], [null, 'Android', 'Chrome', 'UA', 0, 1, 0, null]);
  const stored = JSON.stringify([await rows(env, 'visitors'), await rows(env, 'visits'), await rows(env, 'points'), await rows(env, 'hits')]);
  assert.ok(!stored.includes('10.0.0.1') && !stored.includes('Mozilla'));
});

test('зі згодою власник бачить місце, а відмова стирає все з пристрою', async () => {
  const env = newEnv();
  await visit(env, { device: DEVICE, point });
  const [who] = await visitors(env);
  assert.deepEqual([who.consent, who.ref, who.km, who.lat], [1, 'М-06', 773.2, point.lat]);
  const { data } = await admin(env, `/admin/visitor?id=${who.id}`);
  assert.equal(data.points.length, 1);
  assert.equal(data.visits.length, 1);
  // Ідентифікатор пристрою в базі не лежить у відкритому вигляді.
  assert.ok(!JSON.stringify(await rows(env, 'visitors')).includes(DEVICE));
  assert.equal((await call(env, '/visit/forget', { method: 'POST', body: { device: DEVICE } })).status, 200);
  assert.deepEqual([await rows(env, 'visitors'), await rows(env, 'visits'), await rows(env, 'points')], [[], [], []]);
});

test('дана згода не робить із однієї людини двох', async () => {
  const env = newEnv();
  await visit(env);
  await visit(env, { device: DEVICE, point });
  const [only, ...rest] = await visitors(env);
  assert.equal(rest.length, 0);
  assert.deepEqual([only.consent, only.visits, only.points], [1, 1, 1]);
});

test('зіпсоване місце не записується, а роботи не рахуються', async () => {
  const env = newEnv();
  await visit(env, { device: DEVICE, point: { ...point, lat: 'тут' } });
  await visit(env, { device: DEVICE, point: { ...point, mode: '<b>' } });
  assert.equal((await rows(env, 'points')).length, 0);
  await visit(env, { device: DEVICE, point: { ...point, ref: '<img src=x>', km: 5 } });
  assert.deepEqual((await rows(env, 'points')).map((p) => [p.ref, p.km]), [[null, null]]);
  await visit(env, {}, { agent: 'Googlebot/2.1', ip: '10.0.0.9' });
  assert.equal((await rows(env, 'visitors')).length, 1);
});

test('статистику бачить лише власник, а чужий сайт її не поповнює', async () => {
  const env = newEnv();
  assert.equal((await visit(env, {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/visit')).status, 405);
  for (const path of ['/admin/stats', '/admin/visitors', '/admin/visitor?id=1']) assert.equal((await call(env, path, { origin: API })).status, 401, path);
  assert.equal((await rows(env, 'visitors')).length, 0);
});

test('зведення рахує гостей і траси', async () => {
  const env = newEnv();
  await visit(env, { device: DEVICE, point });
  await visit(env, {}, { ip: '10.0.0.2' });
  // Та сама людина ще раз.
  await visit(env, { device: DEVICE });
  const data = await stats(env);
  assert.deepEqual(data.today, { visitors: 2, users: 0, guests: 2, visits: 2 });
  assert.equal(data.days.length, 30);
  assert.equal(data.days.at(-1).guests, 2);
  assert.deepEqual(data.roads, [{ ref: 'М-06', visitors: 1, points: 1 }]);
  assert.deepEqual(data.countries, [{ name: 'UA', n: 2 }]);
});

test('старе видаляється, а власник може прибрати відвідувача сам', async () => {
  const env = newEnv();
  await visit(env, { device: DEVICE, point });
  await purge(env);
  assert.equal((await rows(env, 'points')).length, 1);
  await purge(env, Math.floor(Date.now() / 1000) + (KEEP_DAYS + 1) * 86400);
  assert.deepEqual([await rows(env, 'visitors'), await rows(env, 'visits'), await rows(env, 'points')], [[], [], []]);
  await visit(env, { device: DEVICE, point });
  const [who] = await visitors(env);
  assert.equal((await admin(env, '/admin/visitor/delete', { id: who.id })).status, 200);
  assert.equal((await rows(env, 'points')).length, 0);
});

test('ключ гостя, виведений з адреси, не переживає добу', async () => {
  const env = newEnv();
  await visit(env);
  await visit(env, { device: DEVICE }, { ip: '10.0.0.2' });
  await purge(env, Math.floor(Date.now() / 1000) + 86400);
  assert.deepEqual((await rows(env, 'visitors')).map((v) => v.key.slice(0, 2)).sort(), ['d:', 'x:']);
  assert.equal((await rows(env, 'hits')).length, 0);
});

test('одна адреса не може наплодити відвідувачів без межі', async () => {
  const env = newEnv();
  for (let i = 0; i < NEW_VISITORS_PER_ADDRESS + 5; i += 1) await visit(env, { device: `${i}`.padStart(32, 'd') });
  assert.equal((await rows(env, 'visitors')).length, NEW_VISITORS_PER_ADDRESS);
  await visit(env, {}, { ip: '10.0.0.2' });
  assert.equal((await rows(env, 'visitors')).length, NEW_VISITORS_PER_ADDRESS + 1);
});

test('скрипт сторінки адміна читається, а карта береться лише з сайту застосунку', async () => {
  const env = { ...newEnv(), APP_URL: `${SITE}/` };
  const response = await worker.fetch(new Request(`${API}/admin`), env);
  const page = await response.text();
  const script = page.match(/<script nonce="[0-9a-f]+">([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
  // Кожен елемент, який шукає скрипт, є на сторінці.
  for (const [, id] of script.matchAll(/\$\('([a-z-]+)'\)/g)) {
    if (id !== 'google') assert.ok(page.includes(`id="${id}"`), id);
  }
  assert.ok(page.includes(`${SITE}/vendor/leaflet.js`));
  assert.match(response.headers.get('content-security-policy'), new RegExp(`img-src data: ${SITE} https://tile\\.openstreetmap\\.org`));
  const bare = await (await worker.fetch(new Request(`${API}/admin`), newEnv())).text();
  assert.ok(!bare.includes('leaflet.js'));
});

test('місце з дороги надсилається зрідка', () => {
  const sent = { ...point, at: 1_000_000 };
  const later = (ms, change = {}) => due(sent, { ...point, ...change }, sent.at + ms);
  assert.equal(due(null, point, 0), true);
  assert.equal(later(10000, { mode: 'mark' }), false);
  assert.equal(later(60000), false);
  assert.equal(later(180000), true);
  assert.equal(later(60000, { ref: 'Н-09' }), true);
  assert.equal(later(60000, { lat: point.lat + 0.03 }), true);
});

test('увійшовши, відвідувач видно за поштою, а видалення облікового запису прибирає статистику', async () => {
  const env = newEnv();
  const token = 't'.repeat(43);
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  await env.DB.prepare("INSERT INTO users (id, sub, email) VALUES (1, 'x', 'driver@example.com')").run();
  await env.DB.prepare("INSERT INTO sessions (hash, user_id, scope, expires) VALUES (?1, 1, 'app', ?2)").bind(hash, Math.floor(Date.now() / 1000) + 60).run();
  await visit(env, { device: DEVICE, token, point });
  assert.equal((await visitors(env))[0].email, 'driver@example.com');
  assert.equal((await stats(env)).today.users, 1);
  assert.equal((await call(env, '/auth/forget', { method: 'POST', body: { token } })).status, 200);
  assert.deepEqual([await rows(env, 'visitors'), await rows(env, 'visits'), await rows(env, 'points')], [[], [], []]);
});
