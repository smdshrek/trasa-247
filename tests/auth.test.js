import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';
import { setPassword } from '../server/password.mjs';

const API = 'https://api.example';
const SITE = 'https://site.example';
const KEY = 'test-admin-key-0123456789';
const OWNER = 'owner@example.com';
const newEnv = (extra) => ({
  DB: localDb(), SALT: 'test', ADMIN_KEY: KEY, ALLOWED_ORIGIN: SITE, APP_URL: `${SITE}/app/`,
  GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', ADMIN_EMAIL: OWNER, ...extra,
});

// Замість Google: власний ключ підпису й підмінений fetch.
const algorithm = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
const b64 = (data) => Buffer.from(data).toString('base64url');
let google = {};
globalThis.fetch = async (url) => {
  if (String(url).includes('/certs')) return Response.json({ keys: [jwk] });
  return Response.json({ id_token: await idToken(google) });
};

async function idToken({ claims, key = pair.privateKey, alg = 'RS256' }) {
  const text = `${b64(JSON.stringify({ alg, kid: 'k1' }))}.${b64(JSON.stringify(claims))}`;
  return `${text}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(text)))}`;
}

async function call(env, path, { method = 'GET', body, origin = SITE, key, ip = '10.0.0.1' } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (origin) headers.origin = origin;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await worker.fetch(new Request(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: response.status, location: response.headers.get('location'), data, text };
}
const send = (env, path, body, extra) => call(env, path, { method: 'POST', body, ...extra });

const VERIFIER = 'v'.repeat(43);
const CHALLENGE = b64(await crypto.subtle.digest('SHA-256', Buffer.from(VERIFIER)));

// Проходить сторінку Google і повертає, куди сервер відправив людину.
async function login(env, { to = 'app', email = 'driver@example.com', sub = email, change = {}, key, alg } = {}) {
  const start = await call(env, `/auth/start?to=${to}&c=${CHALLENGE}`, { origin: null });
  const query = new URL(start.location).searchParams;
  const time = Math.floor(Date.now() / 1000);
  google = {
    key, alg,
    claims: { iss: 'https://accounts.google.com', aud: 'client-id', exp: time + 600, iat: time, nonce: query.get('nonce'), email, email_verified: true, sub, ...change },
  };
  const back = await call(env, `/auth/callback?code=abc&state=${query.get('state')}`, { origin: null });
  return { start, state: query.get('state'), back, grant: /#signin=([\w-]+)$/.exec(back.location ?? '')?.[1] };
}

async function signIn(env, options = {}) {
  const { grant } = await login(env, options);
  const origin = options.to === 'admin' ? API : SITE;
  return (await send(env, '/auth/redeem', { grant, verifier: VERIFIER }, { origin })).data.token;
}

const post = { ref: 'М-06', km: 773, lat: 48.4546, lon: 22.694 };

test('вхід веде на Google і повертає ключ сеансу лише тому, хто його почав', async () => {
  const env = newEnv();
  const { start, back, grant, state } = await login(env);
  const target = new URL(start.location);
  assert.equal(target.origin, 'https://accounts.google.com');
  assert.equal(target.searchParams.get('redirect_uri'), `${API}/auth/callback`);
  assert.equal(target.searchParams.get('scope'), 'openid email');
  assert.ok(back.location.startsWith(`${SITE}/app/#signin=`));
  const done = await send(env, '/auth/redeem', { grant, verifier: VERIFIER });
  assert.equal(done.status, 200);
  assert.equal(done.data.email, 'driver@example.com');
  const me = await send(env, '/auth/me', { token: done.data.token });
  assert.deepEqual(me.data, { email: 'driver@example.com', status: 'normal', approved: 0, rejected: 0, pending: 0 });
  // Дозвіл і state одноразові.
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: VERIFIER })).status, 401);
  assert.equal((await call(env, `/auth/callback?code=abc&state=${state}`, { origin: null })).status, 400);
});

test('чужий пристрій, чужий сайт і прострочений дозвіл ключа не отримують', async () => {
  const env = newEnv();
  let { grant } = await login(env);
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: 'x'.repeat(43) })).status, 401);
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: VERIFIER })).status, 401);
  ({ grant } = await login(env));
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: VERIFIER }, { origin: 'https://other.example' })).status, 403);
  ({ grant } = await login(env, { to: 'admin', email: OWNER }));
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: VERIFIER })).status, 401);
  ({ grant } = await login(env));
  await env.DB.prepare('UPDATE logins SET created = created - 200').run();
  assert.equal((await send(env, '/auth/redeem', { grant, verifier: VERIFIER })).status, 401);
});

test('підроблена чи чужа відповідь Google не приймається', async () => {
  const env = newEnv();
  const time = Math.floor(Date.now() / 1000);
  const bad = [
    { change: { aud: 'someone-else' } },
    { change: { iss: 'https://evil.example' } },
    { change: { exp: time - 3600 } },
    { change: { nonce: 'other' } },
    { change: { email_verified: false } },
    { key: other.privateKey },
    { alg: 'HS256' },
  ];
  for (const options of bad) {
    const { back } = await login(env, options);
    assert.equal(back.location, `${SITE}/app/#signin-error=google`, JSON.stringify(options.change ?? options.alg ?? 'key'));
  }
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM users').first()).n, 0);
});

test('кабінет власника відкривається лише з його пошти', async () => {
  const env = newEnv({ ADMIN_EMAIL: 'Owner@Example.com' });
  const stranger = await login(env, { to: 'admin' });
  assert.equal(stranger.back.location, `${API}/admin#signin-error=not-owner`);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM users').first()).n, 0);
  const admin = await signIn(env, { to: 'admin', email: OWNER });
  assert.equal((await call(env, '/admin/pending', { key: admin, origin: null })).status, 200);
  // Ключ із застосунку, навіть власника, кабінету не відкриває.
  const app = await signIn(env, { email: OWNER });
  assert.equal((await call(env, '/admin/pending', { key: app, origin: null })).status, 401);
  assert.equal((await call(env, '/admin/pending', { key: KEY, origin: null })).status, 200);
  // Інша пошта власника в налаштуваннях припиняє старі сеанси.
  assert.equal((await call({ ...env, ADMIN_EMAIL: 'new@example.com' }, '/admin/pending', { key: admin, origin: null })).status, 401);
});

test('стовпчик пам’ятає автора, а вихід і видалення облікового запису працюють', async () => {
  const env = newEnv();
  const token = await signIn(env);
  await send(env, '/posts', { ...post, token });
  assert.equal((await send(env, '/auth/me', { token })).data.pending, 1);
  const stale = await send(env, '/posts', { ...post, km: 774, token: 'z'.repeat(43) });
  assert.deepEqual(stale.data, { ok: true, signedOut: true });
  await send(env, '/auth/logout', { token });
  assert.equal((await send(env, '/auth/me', { token })).status, 401);
  const again = await signIn(env);
  await send(env, '/auth/forget', { token: again });
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM users').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT count(user_id) AS n FROM posts').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM posts').first()).n, 2);
});

test('без налаштувань Google вхід вимкнений, а решта працює', async () => {
  const env = newEnv({ GOOGLE_CLIENT_ID: '' });
  assert.equal((await call(env, `/auth/start?to=app&c=${CHALLENGE}`, { origin: null })).status, 503);
  assert.ok(!(await call(env, '/admin', { origin: null })).text.includes('id="google"'));
  assert.ok((await call(newEnv(), '/admin', { origin: null })).text.includes('id="google"'));
  assert.equal((await send(env, '/posts', post)).status, 200);
});

const near = '/posts?lat=48.5&lon=22.7&ref=%D0%9C-06';
const adminKey = { key: KEY, origin: null };
const setStatus = async (env, email, status) => {
  const { users } = (await call(env, '/admin/users', adminKey)).data;
  const { id } = users.find((u) => u.email === email);
  return send(env, '/admin/user', { id, status }, adminKey);
};

test('стовпчик довіреного видно відразу, але суперечка з відомим іде власнику', async () => {
  const env = newEnv();
  const token = await signIn(env);
  await setStatus(env, 'driver@example.com', 'trusted');
  await send(env, '/posts', { ...post, token });
  assert.deepEqual((await call(env, near)).data.posts, [post]);
  await send(env, '/posts', { ...post, lat: post.lat + 0.02, token });
  assert.equal((await call(env, '/admin/pending', adminKey)).data.posts.length, 1);
  assert.equal((await call(env, '/admin/auto', adminKey)).data.posts[0].email, 'driver@example.com');
});

test('довірений із числом, що не сходиться з сусідніми, іде власнику з позначкою', async () => {
  const env = newEnv();
  const token = await signIn(env);
  await setStatus(env, 'driver@example.com', 'trusted');
  await send(env, '/posts', { ...post, km: 100, lat: 48.0, lon: 23.0, token });
  await send(env, '/posts', { ...post, km: 120, lat: 48.18, lon: 23.0, token });
  await send(env, '/posts', { ...post, km: 150, lat: 48.09, lon: 23.0, token });
  const { posts } = (await call(env, '/admin/pending', adminKey)).data;
  assert.equal(posts.length, 1);
  assert.equal(posts[0].km, 150);
  assert.ok(posts[0].doubt);
});

test('довірений підтверджує на місці те, що чекало в черзі', async () => {
  const env = newEnv();
  await send(env, '/posts', post);
  const token = await signIn(env, { email: OWNER });
  assert.equal((await send(env, '/posts', { ...post, token })).data.known, true);
  assert.equal((await call(env, near)).data.posts.length, 1);
  // У списку видно, хто саме підтвердив, а не лише автора.
  assert.equal((await call(env, '/admin/auto', adminKey)).data.posts[0].approver, OWNER);
});

test('власник бачить, хто подавав хибне, і блокує', async () => {
  const env = newEnv();
  const token = await signIn(env);
  await send(env, '/posts', { ...post, token });
  await send(env, '/posts', { ...post, km: 774, token });
  const [first] = (await call(env, '/admin/pending', adminKey)).data.posts;
  await send(env, '/admin/delete', { ids: [first.id] }, adminKey);
  await setStatus(env, 'driver@example.com', 'blocked');
  const [user] = (await call(env, '/admin/users', adminKey)).data.users;
  assert.deepEqual([user.status, user.rejected, user.pending], ['blocked', 2, 0]);
  const refused = await send(env, '/posts', { ...post, km: 775, token });
  assert.deepEqual([refused.status, refused.data.blocked], [403, true]);
  // Видалення облікового запису не знімає блокування.
  await send(env, '/auth/forget', { token });
  const again = await signIn(env);
  assert.equal((await send(env, '/auth/me', { token: again })).data.status, 'blocked');
});

test('користувачів бачить і статуси змінює лише власник', async () => {
  const env = newEnv();
  const token = await signIn(env);
  assert.equal((await call(env, '/admin/users', { key: token, origin: null })).status, 401);
  assert.equal((await send(env, '/admin/user', { id: 1, status: 'trusted' }, { origin: null })).status, 401);
  assert.equal((await send(env, '/admin/user', { id: 1, status: 'admin' }, adminKey)).status, 400);
});

test('власник вмикає й вимикає згенеровані стовпчики', async () => {
  const env = newEnv();
  assert.deepEqual((await call(env, '/config')).data, { signin: true, generated: true });
  await send(env, '/admin/settings', { generated: false }, adminKey);
  assert.equal((await call(env, '/config')).data.generated, false);
  assert.equal((await call(env, '/config', { origin: 'https://other.example' })).status, 403);
});

const PASSWORD = 'correct horse battery';
const passwordEnv = async (extra) => {
  const env = newEnv({ ADMIN_EMAIL: `${OWNER}, Second@Example.com`, ...extra });
  for (const email of [OWNER, 'second@example.com']) await setPassword(env.DB, env, email, PASSWORD);
  return env;
};
const enter = (env, email, password = PASSWORD, extra = {}) => send(env, '/auth/password', { email, password }, { origin: API, ...extra });

test('обидва адміни входять з паролем і бачать чергу, а інші ні', async () => {
  const env = await passwordEnv();
  for (const email of ['Owner@Example.com', 'second@example.com']) {
    const signed = await enter(env, email);
    assert.equal(signed.status, 200);
    assert.equal((await call(env, '/admin/pending', { key: signed.data.token, origin: null })).status, 200);
  }
  assert.equal((await enter(env, OWNER, 'wrong password 1')).status, 401);
  assert.equal((await enter(env, 'driver@example.com')).status, 401);
  assert.equal((await enter(env, OWNER, '')).status, 401);
  // Пароль у відкритому вигляді ніде не лежить.
  const saved = await env.DB.prepare('SELECT * FROM passwords WHERE email = ?1').bind(OWNER).first();
  assert.ok(!JSON.stringify(saved).includes(PASSWORD));
});

test('пароль приймається лише зі сторінки самого сервера', async () => {
  const env = await passwordEnv();
  assert.equal((await enter(env, OWNER, PASSWORD, { origin: SITE })).status, 403);
  assert.equal((await enter(env, OWNER, PASSWORD, { origin: 'https://other.example' })).status, 403);
  assert.equal((await enter(env, OWNER, PASSWORD, { origin: null })).status, 403);
});

test('зміна пароля й вилучення з адмінів припиняють старі входи', async () => {
  const env = await passwordEnv();
  const token = (await enter(env, OWNER)).data.token;
  assert.equal((await call({ ...env, ADMIN_EMAIL: 'second@example.com' }, '/admin/pending', { key: token, origin: null })).status, 401);
  await setPassword(env.DB, env, OWNER, 'another long password');
  assert.equal((await call(env, '/admin/pending', { key: token, origin: null })).status, 401);
  assert.equal((await enter(env, OWNER)).status, 401);
  await assert.rejects(setPassword(env.DB, env, 'driver@example.com', PASSWORD), /ADMIN_EMAIL/);
  await assert.rejects(setPassword(env.DB, env, OWNER, 'short'), /12/);
});

test('підбір пароля зупиняється і з однієї адреси, і з багатьох', async () => {
  const env = await passwordEnv();
  // Менше кіл обчислення лише тут: спроб багато, а перевіряється їхня межа.
  const quick = await worker.hashPassword(PASSWORD, undefined, 1000);
  await env.DB.prepare('UPDATE passwords SET salt = ?1, hash = ?2, iterations = ?3').bind(quick.salt, quick.hash, quick.iterations).run();
  for (let i = 0; i < worker.limits.password; i += 1) await enter(env, OWNER, `wrong password ${i}`);
  assert.equal((await enter(env, OWNER)).status, 429);
  // Багато адрес: обліковий запис теж має свою межу.
  for (let i = worker.limits.password; i < worker.limits.account; i += 1) await enter(env, OWNER, 'wrong password', { ip: `10.0.1.${i}` });
  assert.equal((await enter(env, OWNER, PASSWORD, { ip: '10.0.2.1' })).status, 429);
  // Другого адміна це не зачіпає.
  assert.equal((await enter(env, 'second@example.com', PASSWORD, { ip: '10.0.2.2' })).status, 200);
});

test('вхід через Google після пароля не створює другого користувача', async () => {
  const env = await passwordEnv();
  await enter(env, OWNER);
  await signIn(env, { to: 'admin', email: OWNER, sub: 'google-owner' });
  const { results } = await env.DB.prepare('SELECT sub FROM users').all();
  assert.deepEqual(results.map((row) => row.sub), ['google-owner']);
  assert.equal((await enter(env, OWNER)).status, 200);
});

test('хвиля спроб входу не займає весь сервер, а межа не видає пошту адміна', async () => {
  const env = await passwordEnv();
  const wave = await Promise.all(Array.from({ length: 6 }, () => enter(env, OWNER, 'wrong password')));
  assert.equal(wave.filter((r) => r.status === 401).length, 2);
  assert.equal(wave.filter((r) => r.status === 429).length, 4);
  assert.equal((await enter(env, OWNER)).status, 200);
  // Чужа пошта впирається в ту саму межу, що й адмінська.
  const quick = await worker.hashPassword(PASSWORD, undefined, 1000);
  await env.DB.prepare('UPDATE passwords SET salt = ?1, hash = ?2, iterations = ?3').bind(quick.salt, quick.hash, quick.iterations).run();
  const answers = [];
  for (let i = 0; i <= worker.limits.account; i += 1) answers.push((await enter(env, 'driver@example.com', 'wrong password', { ip: `10.1.0.${i}` })).status);
  assert.equal(answers.at(-2), 401);
  assert.equal(answers.at(-1), 429);
});
