import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';
import { digestText, kyivNow, maybeDigest } from '../server/digest.mjs';
import { makeNotifier } from '../server/notify.mjs';

const API = 'https://api.example';
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';

// Підставний Telegram: запам'ятовує, що йому надіслали.
function telegram(options = {}) {
  const calls = [];
  const send = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, chat: body.chat_id, text: body.text });
    return { ok: options.ok ?? true, status: options.status ?? 200 };
  };
  return { calls, send };
}
const notifier = (fake, extra = {}) => makeNotifier({ token: '123:SECRET', chats: '11, 22', base: API, send: fake.send, pause: 0, ...extra });

test('без ключа бота чи чату сповіщень немає', () => {
  assert.equal(makeNotifier({ token: '', chats: '1' }), null);
  assert.equal(makeNotifier({ token: 'x', chats: ' , ' }), null);
});

test('повідомлення йде в кожен чат, з посиланням на /admin за потреби', async () => {
  const fake = telegram();
  const notify = notifier(fake);
  notify('Привіт');
  notify('Є робота', { admin: true });
  await notify.flush();
  assert.deepEqual(fake.calls.map((c) => [c.chat, c.text]), [
    ['11', 'Привіт'], ['22', 'Привіт'],
    ['11', `Є робота\n${API}/admin`], ['22', `Є робота\n${API}/admin`],
  ]);
  assert.ok(fake.calls[0].url.startsWith('https://api.telegram.org/bot123:SECRET/sendMessage'));
});

test('однакова подія не повторюється частіше за вказаний час', async () => {
  const fake = telegram();
  let time = 1000;
  const notify = notifier(fake, { chats: '1', now: () => time });
  notify('збій', { key: 'a', every: 5000 });
  notify('збій', { key: 'a', every: 5000 });
  notify('інше', { key: 'b', every: 5000 });
  time += 6000;
  notify('збій', { key: 'a', every: 5000 });
  await notify.flush();
  assert.deepEqual(fake.calls.map((c) => c.text), ['збій', 'інше', 'збій']);
});

test('надто багато подій за хвилину зводяться до одного рядка', async () => {
  const fake = telegram();
  let time = 0;
  const notify = notifier(fake, { chats: '1', now: () => time });
  for (let i = 0; i < 20; i++) notify(`подія ${i}`);
  time = 61000;
  notify('далі');
  await notify.flush();
  const texts = fake.calls.map((c) => c.text);
  assert.equal(texts.filter((t) => t.startsWith('подія')).length, 15);
  assert.ok(texts.some((t) => t.includes('ще 5 не показано')));
  assert.equal(texts.at(-1), 'далі');
});

test('відмова Telegram не кидає помилку й не показує ключ бота', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const bad = notifier(telegram({ ok: false, status: 401 }), { chats: '1' });
    bad('x');
    await bad.flush();
    const broken = makeNotifier({ token: '123:SECRET', chats: '1', pause: 0, send: async (url) => { throw new TypeError(`fetch failed ${url}`); } });
    broken('x');
    await broken.flush();
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 2);
  assert.ok(!logged.join('\n').includes('SECRET'));
});

// Сервер із підставним сповіщенням.
function server() {
  const told = [];
  const env = { DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE, ADMIN_EMAIL: 'owner@example.com', notify: (text, options) => told.push({ text, ...options }) };
  return { env, told };
}
async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1' } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(new Request(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
  return { status: response.status, data: await response.json().catch(() => null) };
}
const post = { ref: 'М-06', km: 100, lat: 50.4, lon: 30.3 };

test('новий стовпчик гостя повідомляє про чергу, без адреси й особистих даних', async () => {
  const { env, told } = server();
  assert.equal((await call(env, '/posts', { method: 'POST', body: post })).status, 200);
  assert.equal(told.length, 1);
  assert.match(told[0].text, /^🆕 Новий стовпчик від гостя чекає схвалення \(у черзі 1\): М-06, км 100/);
  assert.equal(told[0].admin, true);
  assert.ok(!told[0].text.includes('10.0.0.1'));
});

test('скарга й повідомлення розробнику доходять, контакт лишається лише в базі', async () => {
  const { env, told } = server();
  await call(env, '/reports', { method: 'POST', body: { ...post, kind: 'number', source: 'shared' } });
  await call(env, '/reports', { method: 'POST', body: { ...post, kind: 'number', source: 'shared' }, ip: '10.0.0.2' });
  await call(env, '/feedback', { method: 'POST', body: { text: 'Дякую за сайт', contact: '@ivan' } });
  assert.equal(told.length, 3);
  assert.match(told[0].text, /Скарга: М-06, км 100, неправильне число/);
  assert.equal(told[0].key, 'report:М-06:100:number');
  assert.match(told[2].text, /Дякую за сайт/);
  assert.match(told[2].text, /з контактом/);
  assert.ok(!told[2].text.includes('@ivan'));
});

test('помилка сповіщення не ламає відповідь сайту', async () => {
  const { env } = server();
  env.notify = () => { throw new Error('Telegram впав'); };
  assert.equal((await call(env, '/posts', { method: 'POST', body: post })).status, 200);
});

test('без сповіщень (як у тестах і локально) усе працює як раніше', async () => {
  const { env } = server();
  delete env.notify;
  assert.equal((await call(env, '/posts', { method: 'POST', body: post })).status, 200);
  assert.equal((await call(env, '/feedback', { method: 'POST', body: { text: 'так' } })).status, 200);
});

test('невдалий вхід в адмінку помітний, а пароль у сповіщення не потрапляє', async () => {
  const { env, told } = server();
  const response = await call(env, '/auth/password', { method: 'POST', origin: API, body: { email: 'owner@example.com', password: 'неправильний-пароль' } });
  assert.equal(response.status, 401);
  assert.equal(told.length, 1);
  assert.match(told[0].text, /Невдала спроба входу/);
  assert.ok(!told[0].text.includes('неправильний-пароль'));
});

test('щоденне зведення надсилається раз на добу й не раніше дев\'ятої за Києвом', async () => {
  const { env, told } = server();
  const notify = (text, options) => told.push({ text, ...options });
  await call(env, '/posts', { method: 'POST', body: post });
  told.length = 0;
  assert.equal(await maybeDigest(env, notify, new Date('2027-01-15T05:00:00Z')), false); // 07:00 у Києві
  assert.equal(await maybeDigest(env, notify, new Date('2027-01-15T07:30:00Z')), true); // 09:30
  assert.equal(await maybeDigest(env, notify, new Date('2027-01-15T15:00:00Z')), false); // вже було
  assert.equal(await maybeDigest(env, notify, new Date('2027-01-16T08:00:00Z')), true); // наступний день
  assert.equal(told.length, 2);
  assert.match(told[0].text, /стовпчики 1, скарги 0/);
  assert.match(await digestText(env), /Відвідувачі сьогодні/);
  assert.deepEqual(kyivNow(new Date('2027-07-01T21:30:00Z')), { day: '2027-07-02', hour: 0 });
});

// Вхід на сайт і координати першої точки візиту (напряму через record, щоб керувати часом).
import { details, record } from '../server/visits.js';

function visitor(told, extra = {}) {
  const env = { DB: localDb(), SALT: 'test', notify: (text) => told.push(text) };
  const context = { user: null, sender: 's1', agent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile', language: 'uk-UA,uk;q=0.9,en;q=0.8', country: 'UA', ref: /^[МНРТОС]-[\d-]+$/, fresh: async () => true, room: async () => true, ...extra };
  return { env, context };
}
const DEVICE_ID = 'a'.repeat(30);
const point = (extra = {}) => ({ lat: 49.84, lon: 24.03, ref: 'М-06', km: 105.4, accuracy: 12, mode: 'locate', ...extra });

test('кожен новий вхід дає повідомлення, а повторне відкриття в межах візиту ні', async () => {
  const told = [];
  const { env, context } = visitor(told);
  await record(env, {}, context, 1000);
  await record(env, {}, context, 1060); // той самий візит
  await record(env, {}, context, 1000 + 2 * 3600); // за дві години: новий вхід
  assert.equal(told.length, 2);
  assert.match(told[0], /^🌐 Новий вхід на сайт: гість · Android 14 · Chrome 120 · UA · мова uk-UA · новий відвідувач/);
  assert.ok(told[1].startsWith('🌐 Новий вхід'));
});

test('без згоди місця в повідомленні немає, зі згодою є точні координати лише для першої точки візиту', async () => {
  const told = [];
  const { env, context } = visitor(told);
  await record(env, { point: point() }, context, 1000); // без device точка ігнорується
  assert.equal(told.length, 1);
  assert.ok(!told[0].includes('49.84'));

  const consented = { device: DEVICE_ID, app: true };
  await record(env, { ...consented, point: point() }, context, 1100);
  const coords = told.filter((text) => text.startsWith('📍'));
  assert.equal(coords.length, 1);
  assert.match(coords[0], /М-06, км 105.4 · точність 12 м\nвизначив своє місце\n49.84, 24.03\nhttps:\/\/www.google.com\/maps\?q=49.84,24.03/);
  assert.match(coords[0], /застосунок/);

  // Друга точка того ж візиту в Telegram не йде, але в базу записується.
  await record(env, { ...consented, point: point({ lat: 49.9, km: 110 }) }, context, 1300);
  assert.equal(told.filter((text) => text.startsWith('📍')).length, 1);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM points').first()).n, 2);

  // Новий візит (через дві години): знову одне повідомлення з координатами.
  await record(env, { ...consented, point: point({ mode: 'drive' }) }, context, 1300 + 7200);
  const all = told.filter((text) => text.startsWith('📍'));
  assert.equal(all.length, 2);
  assert.match(all[1], /їде \(режим водіння\)/);
});

test('у повідомленні про вхід немає пошти й адреси, адмін позначений, боти пропускаються', async () => {
  const told = [];
  const { env, context } = visitor(told, { user: { id: 7, email: 'owner@example.com' }, owner: true });
  await record(env, {}, context, 1000);
  assert.match(told[0], /адмін · Android 14/);
  assert.ok(!told.join('\n').includes('owner@example.com'));
  assert.ok(!told.join('\n').includes('s1'));
  const bots = [];
  const bot = visitor(bots, { agent: 'Googlebot/2.1' });
  await record(bot.env, {}, bot.context, 1000);
  assert.equal(bots.length, 0);
});

test('збій сповіщення не заважає записати візит', async () => {
  const { env, context } = visitor([]);
  env.notify = () => { throw new Error('Telegram впав'); };
  await record(env, { device: DEVICE_ID, point: point() }, context, 1000);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM visits').first()).n, 1);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM points').first()).n, 1);
});

test('версії системи й браузера та мова беруться з заголовків, а модель лише коли її названо', () => {
  const android = 'Mozilla/5.0 (Linux; Android 13; SM-S918B Build/TP1A) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36';
  assert.deepEqual(details(android, 'uk-UA,uk;q=0.9'), { system: 'Android 13', model: 'SM-S918B', browserVersion: '120', language: 'uk-UA' });
  // Chrome ховає модель за «K».
  assert.equal(details('Mozilla/5.0 (Linux; Android 10; K) Chrome/120.0.0.0 Mobile Safari/537.36').model, '');
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Version/17.2 Mobile/15E148 Safari/604.1';
  assert.deepEqual(details(iphone, 'en'), { system: 'iOS 17.2', model: '', browserVersion: '17', language: 'en' });
  assert.equal(details('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36 Edg/120.0').system, 'Windows 10/11');
  assert.equal(details('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Edg/119.0.1').browserVersion, '119');
  assert.equal(details('', '').system, '');
  assert.equal(details('x', '<script>').language, '');
});

test('координати в сповіщенні округлені до п\'яти знаків', async () => {
  const told = [];
  const { env, context } = visitor(told);
  await record(env, { device: DEVICE_ID, point: point({ lat: 49.94815411852069, lon: 24.059572270773607 }) }, context, 1000);
  const coords = told.find((text) => text.startsWith('📍'));
  assert.match(coords, /\n49\.94815, 24\.05957\n/);
  assert.ok(coords.includes('maps?q=49.94815,24.05957'));
  assert.ok(!coords.includes('9411852069'));
});
