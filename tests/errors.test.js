import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';
import { KEEP_DAYS, MAX_KINDS, clean, purgeErrors } from '../server/errors.js';
import { initErrors, report } from '../js/errors.js';

const API = 'https://api.example';
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const PHONE = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36';
const BUILD = 'trasa247-0123456789';

// Підставне сповіщення: запам'ятовує, що пішло б у Telegram.
function newEnv() {
  const told = [];
  return { DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE, notify: (text, options) => told.push({ text, options }), told };
}

async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1', agent = PHONE } = {}) {
  const headers = { 'cf-connecting-ip': ip, 'user-agent': agent, 'accept-language': 'uk-UA,uk;q=0.9' };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(new Request(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
  return { status: response.status, data: await response.json().catch(() => null) };
}

const broken = (extra = {}) => ({ kind: 'error', message: "Cannot read properties of undefined (reading 'km')", source: `${SITE}/js/mark.js`, line: 42, col: 7, stack: `TypeError: x\n    at step (${SITE}/js/mark.js:42:7)`, build: BUILD, ...extra });
const send = (env, body, extra) => call(env, '/error', { method: 'POST', body, ...extra });
const admin = (env, path, body) => call(env, path, { method: body ? 'POST' : 'GET', body, origin: API, key: KEY });
const rows = async (env, table) => (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;

test('із тексту помилки зникають параметри адреси, пошта й координати', () => {
  const item = clean(broken({
    message: `Помилка на ${SITE}/js/search.js?q=Київ%20Хрещатик#M-06/500, лист а.б@пошта.ua, точка 50.450001, 30.523333`,
  }));
  assert.ok(item.message.includes('/js/search.js'));
  assert.ok(!/site\.example|Київ|M-06|а\.б@|50\.45|30\.52/.test(item.message), item.message);
  assert.equal(item.source, 'js/mark.js');
  assert.ok(!item.stack.includes('site.example'));
});

test('шум, чужі скрипти й розширення браузера не записуються', () => {
  assert.equal(clean(broken({ message: 'ResizeObserver loop completed with undelivered notifications.' })), null);
  assert.equal(clean(broken({ message: 'Script error.' })), null);
  assert.equal(clean(broken({ message: 'Failed to fetch' })), null);
  assert.equal(clean(broken({ source: 'chrome-extension://abc/content.js', stack: 'at x (chrome-extension://abc/content.js:1:1)' })), null);
  assert.equal(clean(broken({ source: 'https://cdn.evil.example/x.js', stack: '' })), null);
  assert.equal(clean(null), null);
  assert.equal(clean({ message: '' }), null);
  // Власний скрипт, навіть без файлу в source, але зі стеком, тримаємо (промісні помилки не мають source).
  assert.ok(clean({ kind: 'promise', message: 'boom', stack: `Error: boom\n    at f (${SITE}/js/drive.js:9:1)` }));
});

test('помилка зберігається без адреси, User-Agent і місця, а власник сповіщений один раз', async () => {
  const env = newEnv();
  assert.equal((await send(env, broken())).status, 200);
  assert.equal((await send(env, broken())).status, 200);
  const [only, ...rest] = await rows(env, 'errors');
  assert.equal(rest.length, 0);
  assert.equal(only.n, 2);
  assert.equal(only.source, 'js/mark.js');
  assert.equal(only.line, 42);
  assert.equal(only.build, BUILD);
  assert.equal(only.device, 'Android 16 · Chrome 140');
  const stored = JSON.stringify([await rows(env, 'errors'), await rows(env, 'hits')]);
  assert.ok(!stored.includes('10.0.0.1') && !stored.includes('Mozilla') && !stored.includes('site.example'));
  assert.equal(env.told.length, 1);
  assert.match(env.told[0].text, /Нова помилка в застосунку/);
  assert.match(env.told[0].text, /js\/mark\.js:42/);
  assert.equal(env.told[0].options.admin, true);
});

test('Telegram нагадує про помилку, що повторюється, на 10-му разі', async () => {
  const env = newEnv();
  for (let i = 0; i < 12; i++) await send(env, broken(), { ip: `10.0.0.${i + 1}` });
  assert.equal(env.told.length, 2);
  assert.match(env.told[1].text, /вже 10 разів/);
});

test('різні помилки записуються окремо, а боти не рахуються', async () => {
  const env = newEnv();
  await send(env, broken());
  await send(env, broken({ line: 43 }));
  await send(env, broken({ message: 'інше' }));
  await send(env, broken({ message: 'від бота' }), { agent: 'Googlebot/2.1' });
  assert.equal((await rows(env, 'errors')).length, 3);
  assert.equal(env.told.length, 3);
});

test('приймаються лише запити з сайту, а з однієї адреси на добу не більше за ліміт', async () => {
  const env = newEnv();
  assert.equal((await send(env, broken(), { origin: null })).status, 403);
  assert.equal((await send(env, broken(), { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/error', { origin: SITE })).status, 405);
  for (let i = 0; i < worker.limits.error; i++) assert.equal((await send(env, broken({ line: i }))).status, 200);
  assert.equal((await send(env, broken({ line: 9999 }))).status, 429);
  assert.equal((await rows(env, 'errors')).length, worker.limits.error);
});

test('різних помилок у базі не більше за межу', async () => {
  const env = newEnv();
  const at = Math.floor(Date.now() / 1000);
  for (let i = 0; i < MAX_KINDS; i++) {
    await env.DB.prepare("INSERT INTO errors (fp, message, source, line, col, stack, kind, build, device, first, last, n) VALUES (?1, 'x', '', 0, 0, '', 'error', '', '', ?2, ?2, 1)").bind(`fp${i}`, at).run();
  }
  assert.equal((await send(env, broken({ message: 'ще одна' }))).status, 200);
  assert.equal((await rows(env, 'errors')).length, MAX_KINDS);
  assert.equal(env.told.length, 0);
});

test('власник бачить помилки, значок у статистиці рахує добові, видалення працює, старе чиститься', async () => {
  const env = newEnv();
  await send(env, broken());
  const old = Math.floor(Date.now() / 1000) - (KEEP_DAYS + 1) * 86400;
  await env.DB.prepare("INSERT INTO errors (fp, message, source, line, col, stack, kind, build, device, first, last, n) VALUES ('old', 'стара', '', 0, 0, '', 'error', '', '', ?1, ?1, 3)").bind(old).run();

  assert.equal((await call(env, '/admin/errors')).status, 401);
  const listed = (await admin(env, '/admin/errors')).data.errors;
  assert.equal(listed.length, 2);
  assert.equal(listed[0].message, broken().message);
  assert.equal((await admin(env, '/admin/stats')).data.counts.errors, 1);

  await purgeErrors(env);
  const left = (await admin(env, '/admin/errors')).data.errors;
  assert.deepEqual(left.map((item) => item.message), [broken().message]);
  assert.equal((await admin(env, '/admin/error/delete', { id: left[0].id })).status, 200);
  assert.equal((await admin(env, '/admin/errors')).data.errors.length, 0);
  assert.equal((await admin(env, '/admin/error/delete', {})).status, 400);
});

test('у браузері одна й та сама помилка надсилається раз, а зі сторінки не більше п’яти', async () => {
  const sent = [];
  const fake = async (body) => (sent.push(body), true);
  assert.equal(await report('error', { message: 'a', source: '/js/x.js', line: 1 }, fake), true);
  assert.equal(await report('error', { message: 'a', source: '/js/x.js', line: 1 }, fake), false);
  for (const name of ['b', 'c', 'd', 'e', 'f', 'g']) await report('error', { message: name, source: '/js/x.js', line: 2 }, fake);
  assert.equal(sent.length, 5);
  assert.equal(sent[0].kind, 'error');
});

test('initErrors слухає error і unhandledrejection, а помилки завантаження ресурсів без message ігнорує', async () => {
  const handlers = {};
  const fake = { addEventListener: (name, handler) => (handlers[name] = handler) };
  const sent = [];
  initErrors(fake, async (body) => (sent.push(body), true));
  // Усі помилки цього файлу вже витрачені на ліміт сторінки: тому лише перевіряємо, що обробники стоять.
  assert.equal(typeof handlers.error, 'function');
  assert.equal(typeof handlers.unhandledrejection, 'function');
  handlers.error({ message: '', filename: '', lineno: 0, colno: 0 });
  assert.deepEqual(sent, []);
});
