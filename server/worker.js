// Сервер спільної бази стовпчиків. Працює на Node із SQLite (main.mjs), обробник запитів
// написаний у формі fetch. Як запустити: server/README.md.
//
// Жоден відкритий запит не віддає всю базу: лише стовпчики поблизу місця або кілометра,
// а кількість запитів з однієї адреси за добу обмежена. Нове бачать усі лише після схвалення.
// Адміни (пошти в ADMIN_EMAIL) входять на /admin з паролем або через Google.
// Вхід через Google необов'язковий: працює, коли задані GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
// ADMIN_EMAIL і APP_URL.
// Статистика відвідувань: visits.js, сторінка власника: admin-page.js.

import { adminPage } from './admin-page.js';
import { doubt } from './doubt.js';
import { Busy, makeGeocoder } from './geocode.js';
import { REPORTS_PER_DAY, forgetError, listErrors, record as recordError } from './errors.js';
import { NEW_VISITORS_PER_ADDRESS, NEW_VISITORS_PER_DAY, POINTS_PER_DAY, forgetDevice, forgetUser, forgetVisitor, listVisitors, record, stats, visitorHistory } from './visits.js';

const NEAR_ROAD = 40000; // м: стовпчики траси біля місця
const NEAR_ANY = 17000; // м: будь-які поблизу, коли траси поруч немає
const NEAR_KM = 41; // км: стовпчики траси біля вказаного кілометра
const LIMIT = 90;
const LIMIT_KM = 20;
const PENDING_LIMIT = 1000;
const FUEL_RADIUS = 30000; // м: заправки біля місця
const FUEL_SAME = 100; // м: ближче це та сама заправка
const FUEL_PENDING_LIMIT = 500;
const SIGN_RADIUS = 20000; // м: знаки біля місця
const SIGN_SAME = 30; // м: ближче такий самий знак уже є
const SIGN_PENDING_LIMIT = 1000;
const SIGN_CODE = /^[1-7](\.\d{1,2}){1,3}(-\d{1,3})?$/; // номер за ПДР
const REPORT_LIMIT = 500; // нерозглянутих скарг разом
const REPORT_KINDS = ['missing', 'number', 'place'];
const REPORT_SOURCES = ['osm', 'shared', 'generated', 'computed'];
const FEEDBACK_LIMIT = 500; // повідомлень розробнику разом
// На адресу за добу; total: нові записи від усіх разом, щоб чергу не можна було засипати.
// photo і photos: нові фото з адреси та від усіх разом; view: перегляди фото з адреси.
const DAY_LIMITS = { read: 250, write: 60, denied: 20, total: 300, login: 20, users: 200, user: 100, password: 20, account: 50, report: 20, reports: 200, feedback: 5, feedbacks: 100, visit: 1500, photo: 20, photos: 150, view: 100, geo: 400, suggest: 1500, error: 30, fuelread: 250, fuel: 20, fuels: 150, signread: 250, sign: 60, signs: 500 };
// Фото стовпчика лише як доказ числа: клієнт зменшує його до JPEG близько 200 КБ.
const PHOTO_BYTES = 400 * 1024;
const PHOTO_BASE64 = Math.ceil(PHOTO_BYTES / 3) * 4;
const POST_BODY = 600 * 1024; // тіло POST /posts із фото в base64; решта запитів до 20 тисяч символів
const DATA_URL = 'data:image/jpeg;base64,';
const PASSWORD_ROUNDS = 600000; // PBKDF2-SHA256; Cloudflare Workers стільки не дають, потрібен власний сервер
const SESSION_SECONDS = { app: 180 * 86400, admin: 7 * 86400 };
const LOGIN_SECONDS = 600; // стільки є на сторінку Google
const GRANT_SECONDS = 120; // стільки живе одноразовий код після повернення

const REF = /^([МНР]-\d\d(-\d\d)?|[ТОС]-\d\d-\d\d(-\d\d)?)$/;

// Пошук адрес і назва місця: запити людини йдуть до Nominatim через нас (geocode.js), нічого не зберігаючи.
const geocoder = makeGeocoder();

async function geocode(url, env) {
  const coder = env.geocoder ?? geocoder;
  const lang = url.searchParams.get('lang') ?? 'uk';
  try {
    if (url.pathname === '/geocode' || url.pathname === '/suggest') {
      const q = url.searchParams.get('q') ?? '';
      if (q.length > 200) return json({ error: 'Запит задовгий.' }, 400);
      const lat = number(url.searchParams.get('lat'), -90, 90);
      const lon = number(url.searchParams.get('lon'), -180, 180);
      return json({ results: await coder[url.pathname === '/suggest' ? 'suggest' : 'search'](q, { lang, near: lat !== null && lon !== null ? { lat, lon } : null }) });
    }
    const lat = number(url.searchParams.get('lat'), -90, 90);
    const lon = number(url.searchParams.get('lon'), -180, 180);
    if (lat === null || lon === null) return json({ error: 'Потрібні lat і lon.' }, 400);
    return json({ place: await coder.reverse({ lat, lon }, { lang }) });
  } catch (error) {
    // Адрес запиту й координат у журнал не потрапляє.
    return json({ error: error instanceof Busy ? 'Сервіс адрес зайнятий, спробуйте за хвилину.' : 'Сервіс адрес не відповів.' }, error instanceof Busy ? 503 : 502);
  }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });

const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

function meters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Одна мережа IPv6 має безліч адрес, тому рахуємо її всю (/56).
function network(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  const [a, b, c, d = 0] = groups.slice(0, 4).map((g) => parseInt(g, 16) || 0);
  return [a, b, c, d >> 8].map((n) => n.toString(16)).join(':');
}

const today = () => new Date().toISOString().slice(0, 10);

// Адреси не зберігаємо: лише відбиток, який щодня інший.
// Сповіщення адміну в Telegram: env.notify є лише на власному сервері. Збій сповіщення нічого не ламає.
// Сюди не потрапляють ні пошти, ні адреси, ні контакти людей, лише те, що стосується роботи сайту.
function tell(env, text, options) {
  try {
    env.notify?.(text, options);
  } catch {
    // сповіщення не головне
  }
}

async function sender(request, env) {
  const ip = network(request.headers.get('cf-connecting-ip') ?? 'local');
  return hex(await digest(`${env.SALT}:${today()}:${ip}`)).slice(0, 32);
}

async function count(env, key) {
  const row = await env.DB.prepare('INSERT INTO hits (key, n) VALUES (?1, 1) ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n').bind(key).first();
  return row.n;
}

const allow = async (request, env, kind) => (await count(env, `${today()}:${kind}:${await sender(request, env)}`)) <= DAY_LIMITS[kind];

const origins = (env) => String(env.ALLOWED_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean);

const number = (value, min, max) => {
  if (value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const now = () => Math.floor(Date.now() / 1000);
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unbase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const fingerprint = async (text) => hex(await digest(text));

// Адміни: пошти зі змінної ADMIN_EMAIL, кілька через кому.
const admins = (env) => String(env.ADMIN_EMAIL ?? '').toLowerCase().split(/[,\s]+/).filter(Boolean);
const isAdmin = (env, email) => admins(env).includes(email);
const googleReady = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.APP_URL && admins(env).length);

// У базі лежать лише сіль і відбиток пароля.
async function hashPassword(password, salt = secret(), iterations = PASSWORD_ROUNDS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unbase64url(salt), iterations }, key, 256);
  return { salt, hash: base64url(new Uint8Array(bits)), iterations };
}

// Відкриті ключі Google, якими підписано відповідь про користувача.
let keys = { list: [], until: 0 };
async function googleKeys(fresh) {
  if (!fresh && Date.now() < keys.until) return keys.list;
  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  const age = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  keys = { list: (await response.json()).keys, until: Date.now() + Math.min(age, 86400) * 1000 };
  return keys.list;
}

async function verifyIdToken(token, env, nonce) {
  const [header, payload, signature] = String(token).split('.');
  const read = (part) => JSON.parse(new TextDecoder().decode(unbase64url(part)));
  const { alg, kid } = read(header);
  if (alg !== 'RS256') return null;
  const jwk = (await googleKeys()).find((k) => k.kid === kid) ?? (await googleKeys(true)).find((k) => k.kid === kid);
  if (!jwk) return null;
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  if (!(await crypto.subtle.verify(algorithm, key, unbase64url(signature), new TextEncoder().encode(`${header}.${payload}`)))) return null;
  const claims = read(payload);
  const good = ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
    && claims.aud === env.GOOGLE_CLIENT_ID && claims.exp > now() - 60 && claims.iat < now() + 300
    && claims.nonce === nonce && claims.email_verified === true && !!claims.sub;
  return good ? { sub: String(claims.sub), email: String(claims.email).toLowerCase() } : null;
}

// Хто за ключем сеансу. Права адміна перевіряються за поштою щоразу, а не лише під час входу.
async function session(token, env, scope) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
  const user = await env.DB.prepare('SELECT u.id, u.email, u.status FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?1 AND s.scope = ?2 AND s.expires > ?3')
    .bind(await fingerprint(token), scope, now()).first();
  if (!user || (scope === 'admin' && !isAdmin(env, user.email))) return null;
  return user;
}

const redirect = (location, status) => new Response(null, { status, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
const plain = (text, status) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

// Крок 1: на сторінку входу Google. challenge прив'язує вхід до пристрою, з якого його почали.
async function startLogin(request, url, env) {
  if (!googleReady(env)) return plain('Вхід через Google ще не налаштований.', 503);
  const scope = url.searchParams.get('to');
  const challenge = url.searchParams.get('c') ?? '';
  if (!SESSION_SECONDS[scope] || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return plain('Почніть вхід із застосунку.', 400);
  if (!(await allow(request, env, 'login'))) return plain('Забагато спроб входу, спробуйте завтра.', 429);
  const state = secret();
  const nonce = secret();
  await env.DB.prepare('DELETE FROM logins WHERE created < ?1').bind(now() - LOGIN_SECONDS).run();
  await env.DB.prepare('INSERT INTO logins (state, challenge, nonce, scope, created) VALUES (?1, ?2, ?3, ?4, ?5)').bind(state, challenge, nonce, scope, now()).run();
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/auth/callback`, response_type: 'code',
    scope: 'openid email', prompt: 'select_account', state, nonce,
  });
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${query}`, 302);
}

// Крок 2: Google повернув людину з кодом. Сторінці віддаємо одноразовий дозвіл у фрагменті адреси.
async function finishLogin(url, env) {
  if (!googleReady(env)) return plain('Вхід через Google ще не налаштований.', 503);
  const state = url.searchParams.get('state') ?? '';
  const login = await env.DB.prepare('DELETE FROM logins WHERE state = ?1 AND grant_hash IS NULL AND created > ?2 RETURNING challenge, nonce, scope')
    .bind(state, now() - LOGIN_SECONDS).first();
  if (!login) return plain('Вхід застарів. Почніть його знову.', 400);
  // Адреси повернення беруться лише з налаштувань, а не із запиту.
  const back = login.scope === 'admin' ? `${url.origin}/admin` : env.APP_URL;
  const fail = (reason) => redirect(`${back}#signin-error=${reason}`, 303);
  const code = url.searchParams.get('code');
  if (!code) return fail('cancelled');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${url.origin}/auth/callback`, grant_type: 'authorization_code' }).toString(),
  });
  const who = response.ok ? await verifyIdToken((await response.json()).id_token, env, login.nonce) : null;
  if (!who) return fail('google');
  if (login.scope === 'admin' && !isAdmin(env, who.email)) return fail('not-owner');
  // Адмін, який досі входив лише з паролем, лишається тим самим користувачем.
  if (isAdmin(env, who.email)) await env.DB.prepare('UPDATE OR IGNORE users SET sub = ?1 WHERE sub = ?2').bind(who.sub, `password:${who.email}`).run();
  const known = await env.DB.prepare('SELECT id FROM users WHERE sub = ?1').bind(who.sub).first();
  if (!known && !isAdmin(env, who.email) && (await count(env, `${today()}:users`)) > DAY_LIMITS.users) return fail('busy');
  const banned = !known && (await env.DB.prepare('SELECT hash FROM banned WHERE hash = ?1').bind(await fingerprint(`${env.SALT}:${who.sub}`)).first());
  const user = await env.DB.prepare('INSERT INTO users (sub, email, status) VALUES (?1, ?2, ?3) ON CONFLICT(sub) DO UPDATE SET email = ?2 RETURNING id')
    .bind(who.sub, who.email, banned ? 'blocked' : 'normal').first();
  if (!known && login.scope !== 'admin') tell(env, `👤 Новий користувач увійшов через Google (№${user.id})${banned ? ', заблокований раніше' : ''}.`, { admin: true });
  const grant = secret();
  await env.DB.prepare("INSERT INTO logins (state, challenge, nonce, scope, created, grant_hash, user_id) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6)")
    .bind(state, login.challenge, login.scope, now(), await fingerprint(grant), user.id).run();
  return redirect(`${back}#signin=${grant}`, 303);
}

// Крок 3: сторінка міняє дозвіл на ключ сеансу й доводить, що вхід почала саме вона.
async function redeem(body, url, origin, env) {
  const { grant, verifier } = body ?? {};
  if (typeof grant !== 'string' || typeof verifier !== 'string') return null;
  const login = await env.DB.prepare('DELETE FROM logins WHERE grant_hash = ?1 RETURNING challenge, scope, created, user_id').bind(await fingerprint(grant)).first();
  if (!login || login.created <= now() - GRANT_SECONDS || base64url(await digest(verifier)) !== login.challenge) return null;
  if (login.scope === 'admin' ? origin !== url.origin : !origins(env).includes(origin)) return null;
  const user = await env.DB.prepare('SELECT email, status FROM users WHERE id = ?1').bind(login.user_id).first();
  if (!user) return null;
  const token = await newSession(env, login.user_id, login.scope);
  if (login.scope === 'admin') tell(env, '🔐 Вхід в адмінку через Google.', { key: 'admin-google', every: 10 * 60 * 1000 });
  return { token, email: user.email, status: user.status };
}

async function newSession(env, userId, scope) {
  const token = secret();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?1').bind(now()).run();
  await env.DB.prepare('INSERT INTO sessions (hash, user_id, scope, expires) VALUES (?1, ?2, ?3, ?4)')
    .bind(await fingerprint(token), userId, scope, now() + SESSION_SECONDS[scope]).run();
  return token;
}

// Перевірка пароля навмисно важка й займає спільні потоки, тому більше двох разом не беремо:
// хвиля спроб не зупинить решту сервера.
let checking = 0;
async function passwordLogin(request, body, env) {
  if (checking >= 2) return { error: 'Зараз забагато спроб входу, спробуйте за хвилину.', status: 429 };
  checking += 1;
  try {
    return await checkPassword(request, body, env);
  } finally {
    checking -= 1;
  }
}

// Вхід адміна з поштою й паролем. Спроби рахуються до перевірки,
// щоб одночасні запити не обійшли межу.
async function checkPassword(request, body, env) {
  const many = { error: 'Забагато спроб, спробуйте завтра.', status: 429 };
  const email = String(body?.email ?? '').trim().toLowerCase();
  const password = typeof body?.password === 'string' && body.password.length <= 200 ? body.password : '';
  const tooMany = () => {
    tell(env, '⚠️ Забагато спроб входу в адмінку: межа за добу вичерпана.', { key: 'password-limit', every: 3600 * 1000 });
    return many;
  };
  if ((await count(env, `${today()}:password:${await sender(request, env)}`)) > DAY_LIMITS.password) return tooMany();
  // Рахуємо будь-яку пошту: інакше межа сама підказала б, котра з них адмінська.
  if ((await count(env, `${today()}:account:${await fingerprint(email)}`)) > DAY_LIMITS.account) return tooMany();
  const saved = isAdmin(env, email) ? await env.DB.prepare('SELECT salt, hash, iterations FROM passwords WHERE email = ?1').bind(email).first() : null;
  // Чужу пошту перевіряємо так само довго, щоб за часом відповіді не вгадати адміна.
  const given = await hashPassword(password, saved?.salt ?? 'AAAAAAAAAAAAAAAAAAAAAA', saved?.iterations ?? PASSWORD_ROUNDS);
  if (!saved || !password || given.hash !== saved.hash) {
    tell(env, '⚠️ Невдала спроба входу в адмінку (невірна пошта або пароль).', { key: 'password-fail', every: 10 * 60 * 1000 });
    return { error: 'Невірна пошта або пароль.', status: 401 };
  }
  tell(env, '🔐 Вхід в адмінку з паролем.', { key: 'admin-password', every: 10 * 60 * 1000 });
  const user = (await env.DB.prepare('SELECT id FROM users WHERE email = ?1 ORDER BY id LIMIT 1').bind(email).first())
    ?? (await env.DB.prepare('INSERT INTO users (sub, email) VALUES (?1, ?2) RETURNING id').bind(`password:${email}`, email).first());
  return { token: await newSession(env, user.id, 'admin'), email };
}

// Запити входу йдуть без кукі й власних заголовків: ключ сеансу лежить у тілі.
async function auth(request, url, env) {
  if (request.method === 'GET' && url.pathname === '/auth/start') return startLogin(request, url, env);
  if (request.method === 'GET' && url.pathname === '/auth/callback') return finishLogin(url, env);
  const origin = request.headers.get('origin');
  if (!origin || (origin !== url.origin && !origins(env).includes(origin))) return json({ error: 'Запит не з цього сервісу.' }, 403);
  const cors = { 'access-control-allow-origin': origin, vary: 'Origin' };
  if (request.method !== 'POST') return json({ error: 'Такий запит не підтримується.' }, 405, cors);
  if (!(await allow(request, env, 'read'))) return json({ error: 'Забагато запитів, спробуйте завтра.' }, 429, cors);
  const body = await readBody(request);
  if (url.pathname === '/auth/password') {
    // Пароль приймається лише зі сторінки /admin самого сервера.
    if (origin !== url.origin) return json({ error: 'Запит не з цього сервісу.' }, 403, cors);
    const { status = 200, ...data } = await passwordLogin(request, body, env);
    return json(data, status, cors);
  }
  if (url.pathname === '/auth/redeem') {
    const signed = await redeem(body, url, origin, env);
    return signed ? json(signed, 200, cors) : json({ error: 'Вхід не вдався, спробуйте ще раз.' }, 401, cors);
  }
  if (url.pathname === '/auth/logout') {
    if (typeof body?.token === 'string') await env.DB.prepare('DELETE FROM sessions WHERE hash = ?1').bind(await fingerprint(body.token)).run();
    return json({ ok: true }, 200, cors);
  }
  if (url.pathname !== '/auth/me' && url.pathname !== '/auth/forget') return json({ error: 'Немає такої сторінки.' }, 404, cors);
  const user = await session(body?.token, env, 'app');
  if (!user) return json({ error: 'Увійдіть знову.', signedOut: true }, 401, cors);
  if (url.pathname === '/auth/forget') {
    // Стовпчики лишаються в базі, але вже ні з ким не пов'язані.
    if (user.status === 'blocked') {
      const { sub } = await env.DB.prepare('SELECT sub FROM users WHERE id = ?1').bind(user.id).first();
      await env.DB.prepare('INSERT OR IGNORE INTO banned (hash) VALUES (?1)').bind(await fingerprint(`${env.SALT}:${sub}`)).run();
    }
    await env.DB.prepare('UPDATE posts SET user_id = NULL WHERE user_id = ?1').bind(user.id).run();
    await env.DB.prepare('UPDATE posts SET approved_by = NULL WHERE approved_by = ?1').bind(user.id).run();
    await env.DB.prepare('UPDATE fuel SET user_id = NULL WHERE user_id = ?1').bind(user.id).run();
    await env.DB.prepare('UPDATE signs SET user_id = NULL WHERE user_id = ?1').bind(user.id).run();
    await forgetUser(env, user.id);
    for (const table of ['sessions', 'logins']) await env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(user.id).run();
    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(user.id).run();
    return json({ ok: true }, 200, cors);
  }
  const { results } = await env.DB.prepare('SELECT status, count(*) AS n FROM posts WHERE user_id = ?1 GROUP BY status').bind(user.id).all();
  const many = (status) => results.find((row) => row.status === status)?.n ?? 0;
  // Стовпчики власника схвалюються самі, тож для нього статус такий самий, як у довіреного.
  const status = isAdmin(env, user.email) ? 'trusted' : user.status;
  return json({ email: user.email, status, approved: many('approved'), rejected: many('rejected'), pending: many('pending') }, 200, cors);
}

// Таблицю photos створює schema.sql під час запуску. Якщо її все ж немає (стара база,
// інша обгортка), фото тихо вимикаються, а решта працює як раніше.
const photosReady = async (env) => !!(await env.DB.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'photos'").first().catch(() => null));

// undefined: фото немає; null: зіпсоване; інакше байти JPEG. Заголовкам не віримо, зображення не розбираємо.
function readPhotoField(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const text = value.startsWith(DATA_URL) ? value.slice(DATA_URL.length) : value;
  if (!text || text.length > PHOTO_BASE64 || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  // Перші байти JPEG: FF D8 FF.
  if (bytes.length > PHOTO_BYTES || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  return bytes;
}

// Лише сам файл: без імені, часу й інших відомостей. Сторінкою його не відкрити.
const jpeg = (data, cache) => new Response(data, {
  headers: { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': cache, 'content-security-policy': "default-src 'none'" },
});

// Фото бачать усі лише для схваленого стовпчика.
async function readPhoto(url, env) {
  const id = url.searchParams.get('id') ?? '';
  const missing = json({ error: 'Немає такого фото.' }, 404);
  if (!/^[1-9]\d{0,11}$/.test(id) || !(await photosReady(env))) return missing;
  const row = await env.DB.prepare("SELECT f.data FROM photos f JOIN posts p ON p.id = f.post_id WHERE f.post_id = ?1 AND p.status = 'approved'").bind(Number(id)).first();
  // private: проміжні кеші не тримають фото, якщо стовпчик потім приберуть.
  return row ? jpeg(row.data, 'private, max-age=86400') : missing;
}

// Фото відхилених і зниклих стовпчиків більше не потрібні.
async function dropPhotos(env) {
  if (await photosReady(env)) await env.DB.prepare("DELETE FROM photos WHERE post_id NOT IN (SELECT id FROM posts WHERE status IN ('pending', 'approved'))").run();
}

// Позначка photo для списків адміна.
async function markPhotos(env, posts) {
  if (!posts.length || !(await photosReady(env))) return posts;
  const { results } = await env.DB.prepare('SELECT post_id FROM photos WHERE post_id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(posts.map((p) => p.id))).all();
  const has = new Set(results.map((row) => row.post_id));
  for (const post of posts) if (has.has(post.id)) post.photo = true;
  return posts;
}

// Номер фото (photo) лише в тих стовпчиків, що його мають: решта відповіді не змінюється.
const postColumns = async (env) => `ref, km, lat, lon${(await photosReady(env)) ? ', (SELECT f.post_id FROM photos f WHERE f.post_id = posts.id) AS photo' : ''}`;
const tidy = (posts) => posts.map(({ photo, ...post }) => (photo ? { ...post, photo } : post));

async function readPosts(url, env) {
  const ref = url.searchParams.get('ref');
  if (ref !== null && !REF.test(ref)) return { error: 'Незрозумілий номер траси.' };
  const km = number(url.searchParams.get('km'), 0, 2000);
  const columns = await postColumns(env);
  if (ref && km !== null) {
    // Округлюємо, щоб запитом не можна було вирізати вужчі шматки.
    const middle = Math.round(km);
    const { results } = await env.DB.prepare(
      `SELECT ${columns} FROM posts WHERE status = 'approved' AND ref = ?1 AND km BETWEEN ?2 AND ?3 ORDER BY abs(km - ?4) LIMIT ?5`,
    ).bind(ref, middle - NEAR_KM, middle + NEAR_KM, middle, LIMIT_KM).all();
    return { posts: tidy(results) };
  }
  const lat = number(url.searchParams.get('lat'), 44, 53);
  const lon = number(url.searchParams.get('lon'), 22, 41);
  if (lat === null || lon === null) return { error: 'Потрібне місце або траса з кілометром.' };
  const center = { lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 };
  const radius = ref ? NEAR_ROAD : NEAR_ANY;
  const dLat = radius / 111000;
  const dLon = dLat / Math.cos((center.lat * Math.PI) / 180);
  const box = [center.lat - dLat, center.lat + dLat, center.lon - dLon, center.lon + dLon];
  // Найближчі першими вже в запиті, щоб обмеження не відрізало випадкові.
  const squeeze = Math.cos((center.lat * Math.PI) / 180) ** 2;
  const query = `SELECT ${columns} FROM posts WHERE status = 'approved' AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4${ref ? ' AND ref = ?8' : ''}
    ORDER BY (lat - ?5) * (lat - ?5) + (lon - ?6) * (lon - ?6) * ?7 LIMIT ${LIMIT}`;
  const { results } = await env.DB.prepare(query).bind(...box, center.lat, center.lon, squeeze, ...(ref ? [ref] : [])).all();
  return { posts: tidy(results.filter((post) => meters(center, post) <= radius)) };
}

// Схвалені стовпчики тієї самої траси поблизу місця (до ~66 км), щоб звірити число з сусідами.
async function approvedNear(env, ref, { lat, lon }) {
  const dLat = 0.6;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const { results } = await env.DB.prepare("SELECT km, lat, lon FROM posts WHERE status = 'approved' AND ref = ?1 AND lat BETWEEN ?2 AND ?3 AND lon BETWEEN ?4 AND ?5 LIMIT 500")
    .bind(ref, lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  return results;
}

function doubtText(found) {
  const expected = found.expected !== undefined ? `, тут очікується близько ${found.expected}` : '';
  return `не сходиться зі стовпчиком ${found.km} км за ${found.away} м${expected}`;
}

async function addPost(body, env, from) {
  const { ref } = body ?? {};
  const km = typeof body?.km === 'number' ? number(body.km, 0, 2000) : null;
  const lat = typeof body?.lat === 'number' ? number(body.lat, 44, 53) : null;
  const lon = typeof body?.lon === 'number' ? number(body.lon, 22, 41) : null;
  if (typeof ref !== 'string' || !REF.test(ref) || km === null || lat === null || lon === null) {
    return json({ error: 'Перевірте трасу, кілометр і місце.' }, 400);
  }
  // Фото перевіряємо до запису: зіпсоване не записує нічого, і клієнт може надіслати стовпчик без нього.
  const photo = readPhotoField(body.photo);
  if (photo === null) return json({ error: 'Фото має бути JPEG до 400 КБ.', badPhoto: true }, 400);
  const told = photo ? (state) => ({ photo: state }) : () => ({});
  // Застарілий ключ сеансу не заважає надіслати: стовпчик піде як від гостя.
  const user = body.token ? await session(body.token, env, 'app') : null;
  const out = body.token && !user ? { signedOut: true } : {};
  if (user?.status === 'blocked') return json({ error: 'Надсилання для вас вимкнене.', blocked: true }, 403);
  const owner = !!user && isAdmin(env, user.email);
  if (user && !owner && (await count(env, `${today()}:user:${user.id}`)) > DAY_LIMITS.user) {
    return json({ error: 'На сьогодні ваших стовпчиків досить, спробуйте завтра.' }, 429);
  }
  const trusted = owner || user?.status === 'trusted';
  const { results } = await env.DB.prepare('SELECT id, lat, lon, status FROM posts WHERE ref = ?1 AND km = ?2').bind(ref, km).all();
  const same = results.filter((post) => meters(post, { lat, lon }) < 200);
  // Такий кілометр уже схвалений деінде: вирішує власник, навіть якщо автор довірений.
  const elsewhere = results.some((post) => post.status === 'approved' && meters(post, { lat, lon }) >= 200);
  if (same.length) {
    // Довірений, стоячи біля стовпчика, підтверджує те, що чекало в черзі.
    const waiting = same.find((post) => post.status === 'pending');
    if (trusted && !elsewhere && waiting) {
      await env.DB.prepare("UPDATE posts SET status = 'approved', auto = 1, approved_by = ?2 WHERE id = ?1").bind(waiting.id, user.id).run();
      tell(env, `✅ Довірений підтвердив стовпчик із черги: ${ref}, км ${km}.`);
    }
    // До чужого стовпчика фото не додається: інакше будь-хто міг би підмінити доказ.
    return json({ ok: true, known: true, ...out, ...told('known') });
  }
  if ((await count(env, `${today()}:total`)) > DAY_LIMITS.total) {
    tell(env, '⚠️ Добова межа нових стовпчиків вичерпана: нові не приймаються до завтра.', { admin: true, key: 'day-limit', every: 6 * 3600 * 1000 });
    return json({ error: 'На сьогодні нових стовпчиків досить, спробуйте завтра.' }, 429);
  }
  // Число, що не сходиться з відомими сусідніми стовпчиками, не схвалюється саме, навіть від довіреного: його дивиться власник.
  const doubtful = !elsewhere ? doubt({ km, lat, lon }, await approvedNear(env, ref, { lat, lon })) : null;
  const approved = trusted && !elsewhere && !doubtful;
  let queued = 0;
  if (!approved) {
    const waiting = await env.DB.prepare("SELECT count(*) AS n FROM posts WHERE status = 'pending'").first();
    if (waiting.n >= PENDING_LIMIT) {
      tell(env, '⚠️ Черга на перевірку заповнена: нові стовпчики не приймаються.', { admin: true, key: 'queue-full', every: 6 * 3600 * 1000 });
      return json({ error: 'Черга на перевірку заповнена, спробуйте пізніше.' }, 503);
    }
    queued = waiting.n + 1;
  }
  // Понад межу фото стовпчик однаково записується, лише без фото. Спершу межа адреси, потім спільна.
  let saved = 'saved';
  if (photo && !(await photosReady(env))) saved = 'off';
  else if (photo && ((await count(env, `${today()}:photo:${from}`)) > DAY_LIMITS.photo || (await count(env, `${today()}:photos`)) > DAY_LIMITS.photos)) saved = 'limit';
  const { id } = await env.DB.prepare('INSERT INTO posts (ref, km, lat, lon, status, sender, user_id, auto, approved_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id')
    .bind(ref, km, lat, lon, approved ? 'approved' : 'pending', from.slice(0, 6), user?.id ?? null, approved ? 1 : 0, approved ? user.id : null).first();
  if (photo && saved === 'saved') {
    await env.DB.prepare('INSERT INTO photos (post_id, data) VALUES (?1, ?2)').bind(id, photo).run().catch((error) => {
      console.error('Фото не записалося:', error.message);
      saved = 'off';
    });
  }
  const who = owner ? 'від власника' : user ? (user.status === 'trusted' ? `від довіреного №${user.id}` : `від користувача №${user.id}`) : 'від гостя';
  const place = `${ref}, км ${km}${photo && saved === 'saved' ? ', з фото' : ''}${doubtful ? ` (увага: ${doubtText(doubtful)})` : ''}`;
  const map = `https://www.google.com/maps?q=${lat},${lon}`;
  tell(env, approved ? `✅ Новий стовпчик ${who} схвалено автоматично: ${place}\n${map}` : `🆕 Новий стовпчик ${who} чекає схвалення (у черзі ${queued}): ${place}\n${map}`, { admin: !approved });
  return json({ ok: true, ...out, ...told(saved) });
}

// Заправки, додані людьми: лише схвалені й лише поблизу місця, округленого до ~10 км.
async function readFuel(url, env) {
  const lat = number(url.searchParams.get('lat'), 44, 53);
  const lon = number(url.searchParams.get('lon'), 22, 41);
  if (lat === null || lon === null) return json({ error: 'Потрібне місце.' }, 400);
  const center = { lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 };
  const dLat = FUEL_RADIUS / 111000;
  const dLon = dLat / Math.cos((center.lat * Math.PI) / 180);
  const { results } = await env.DB.prepare("SELECT lat, lon, name FROM fuel WHERE status = 'approved' AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4 LIMIT 200")
    .bind(center.lat - dLat, center.lat + dLat, center.lon - dLon, center.lon + dLon).all();
  return json({ stations: results.filter((s) => meters(center, s) <= FUEL_RADIUS) });
}

async function addFuel(body, env, from) {
  const lat = typeof body?.lat === 'number' ? number(body.lat, 44, 53) : null;
  const lon = typeof body?.lon === 'number' ? number(body.lon, 22, 41) : null;
  // Назва потрапляє в підписи й сповіщення: без керівних символів і переносів.
  const name = typeof body?.name === 'string' ? body.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() : '';
  if (lat === null || lon === null || name.length > 60) return json({ error: 'Перевірте місце й назву заправки.' }, 400);
  const user = body.token ? await session(body.token, env, 'app') : null;
  const out = body.token && !user ? { signedOut: true } : {};
  if (user?.status === 'blocked') return json({ error: 'Надсилання для вас вимкнене.', blocked: true }, 403);
  const owner = !!user && isAdmin(env, user.email);
  const trusted = owner || user?.status === 'trusted';
  const dLat = FUEL_SAME / 111000;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const { results } = await env.DB.prepare("SELECT lat, lon FROM fuel WHERE status IN ('pending', 'approved', 'rejected') AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4")
    .bind(lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  if (results.some((s) => meters(s, { lat, lon }) < FUEL_SAME)) return json({ ok: true, known: true, ...out });
  if ((await count(env, `${today()}:fuels`)) > DAY_LIMITS.fuels) return json({ error: 'На сьогодні нових заправок досить, спробуйте завтра.' }, 429);
  if (!trusted) {
    const { n } = await env.DB.prepare("SELECT count(*) AS n FROM fuel WHERE status = 'pending'").first();
    if (n >= FUEL_PENDING_LIMIT) return json({ error: 'Черга на перевірку заповнена, спробуйте пізніше.' }, 503);
  }
  await env.DB.prepare('INSERT INTO fuel (lat, lon, name, status, sender, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(lat, lon, name, trusted ? 'approved' : 'pending', from.slice(0, 6), user?.id ?? null).run();
  const what = `${name || 'без назви'}\nhttps://www.google.com/maps?q=${lat},${lon}`;
  tell(env, trusted ? `✅ Нова заправка схвалена автоматично: ${what}` : `⛽ Нова заправка чекає схвалення: ${what}`, { admin: !trusted });
  return json({ ok: true, ...out });
}

// Дорожні знаки від людей: лише схвалені й лише поблизу місця, округленого до ~10 км.
async function readSigns(url, env) {
  const lat = number(url.searchParams.get('lat'), 44, 53);
  const lon = number(url.searchParams.get('lon'), 22, 41);
  if (lat === null || lon === null) return json({ error: 'Потрібне місце.' }, 400);
  const center = { lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 };
  const dLat = SIGN_RADIUS / 111000;
  const dLon = dLat / Math.cos((center.lat * Math.PI) / 180);
  const { results } = await env.DB.prepare("SELECT code, lat, lon, name, course FROM signs LEFT JOIN sign_courses ON sign_id = id WHERE status = 'approved' AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4 LIMIT 1000")
    .bind(center.lat - dLat, center.lat + dLat, center.lon - dLon, center.lon + dLon).all();
  return json({ signs: results.map(({ course, ...sign }) => (course === null ? sign : { ...sign, course })) });
}

// Такий самий знак поруч. Для зустрічного напрямку це вже інший знак.
async function knownSign(env, code, lat, lon, course) {
  const dLat = SIGN_SAME / 111000;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const { results } = await env.DB.prepare('SELECT lat, lon, course FROM signs LEFT JOIN sign_courses ON sign_id = id WHERE code = ?1 AND lat BETWEEN ?2 AND ?3 AND lon BETWEEN ?4 AND ?5')
    .bind(code, lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  const facing = (other) => course === null || other === null || Math.abs(((course - other + 540) % 360) - 180) <= 90;
  return results.some((s) => meters(s, { lat, lon }) < SIGN_SAME && facing(s.course));
}

// Початок і кінець: з протилежного боку дороги стоїть парний знак.
const SIGN_PAIRS = [['5.49', '5.50'], ['5.51', '5.52'], ['5.53', '5.54'], ['5.34', '5.35'], ['5.36', '5.37']];
const pairOf = (code) => SIGN_PAIRS.find((p) => p.includes(code))?.find((other) => other !== code);

async function addSign(body, env, from) {
  const lat = typeof body?.lat === 'number' ? number(body.lat, 44, 53) : null;
  const lon = typeof body?.lon === 'number' ? number(body.lon, 22, 41) : null;
  const code = typeof body?.code === 'string' && SIGN_CODE.test(body.code) ? body.code : null;
  const name = typeof body?.name === 'string' ? body.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() : '';
  const course = body?.course ?? null;
  if (course !== null && !(Number.isInteger(course) && course >= 0 && course < 360)) return json({ error: 'Перевірте знак, місце й назву.' }, 400);
  if (lat === null || lon === null || !code || name.length > 60) return json({ error: 'Перевірте знак, місце й назву.' }, 400);
  const user = body.token ? await session(body.token, env, 'app') : null;
  const out = body.token && !user ? { signedOut: true } : {};
  if (user?.status === 'blocked') return json({ error: 'Надсилання для вас вимкнене.', blocked: true }, 403);
  const owner = !!user && isAdmin(env, user.email);
  const trusted = owner || user?.status === 'trusted';
  if (await knownSign(env, code, lat, lon, course)) return json({ ok: true, known: true, ...out });
  if ((await count(env, `${today()}:signs`)) > DAY_LIMITS.signs) return json({ error: 'На сьогодні нових знаків досить, спробуйте завтра.' }, 429);
  if (!trusted) {
    const { n } = await env.DB.prepare("SELECT count(*) AS n FROM signs WHERE status = 'pending'").first();
    if (n >= SIGN_PENDING_LIMIT) return json({ error: 'Черга на перевірку заповнена, спробуйте пізніше.' }, 503);
  }
  const insert = async (signCode, signCourse) => {
    const { id } = await env.DB.prepare('INSERT INTO signs (code, lat, lon, name, status, sender, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id')
      .bind(signCode, lat, lon, name, trusted ? 'approved' : 'pending', from.slice(0, 6), user?.id ?? null).first();
    if (signCourse !== null) await env.DB.prepare('INSERT OR REPLACE INTO sign_courses (sign_id, course) VALUES (?1, ?2)').bind(id, signCourse).run();
  };
  await insert(code, course);
  // Без напрямку не знаємо, який бік протилежний.
  const pair = course === null ? undefined : pairOf(code);
  const back = (course + 180) % 360;
  if (pair && !(await knownSign(env, pair, lat, lon, back))) await insert(pair, back);
  const what = `${code}${name ? ` «${name}»` : ''}\nhttps://www.google.com/maps?q=${lat},${lon}`;
  tell(env, trusted ? `✅ Новий знак схвалено автоматично: ${what}` : `🚧 Новий знак чекає схвалення: ${what}`, { admin: !trusted });
  return json({ ok: true, ...out });
}

// Скарга на стовпчик. Нічого не міняє сама: лише потрапляє до власника.
async function addReport(body, env, from) {
  const { ref, kind, source } = body ?? {};
  const km = typeof body?.km === 'number' ? number(body.km, 0, 2000) : null;
  const lat = typeof body?.lat === 'number' ? number(body.lat, 44, 53) : null;
  const lon = typeof body?.lon === 'number' ? number(body.lon, 22, 41) : null;
  if (typeof ref !== 'string' || !REF.test(ref) || km === null || lat === null || lon === null || !REPORT_KINDS.includes(kind) || !REPORT_SOURCES.includes(source)) {
    return json({ error: 'Незрозуміла скарга.' }, 400);
  }
  if ((await count(env, `${today()}:reports`)) > DAY_LIMITS.reports) return json({ error: 'На сьогодні скарг досить, спробуйте завтра.' }, 429);
  const { n } = await env.DB.prepare('SELECT count(*) AS n FROM reports').first();
  if (n >= REPORT_LIMIT) return json({ error: 'Забагато нерозглянутих скарг, спробуйте пізніше.' }, 503);
  const round = (value) => Math.round(value * 100000) / 100000;
  await env.DB.prepare('INSERT OR IGNORE INTO reports (ref, km, lat, lon, kind, source, sender) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(ref, km, round(lat), round(lon), kind, source, from.slice(0, 12)).run();
  const what = { missing: 'такого стовпчика немає', number: 'неправильне число', place: 'неправильне місце' }[kind];
  tell(env, `🚩 Скарга: ${ref}, км ${km}, ${what}.\nhttps://www.google.com/maps?q=${round(lat)},${round(lon)}`, { admin: true, key: `report:${ref}:${km}:${kind}`, every: 3600 * 1000 });
  return json({ ok: true });
}

// Схвалений стовпчик спільної бази, на який скаржаться, якщо такий є.
async function reported(env, report) {
  const { results } = await env.DB.prepare("SELECT id, lat, lon FROM posts WHERE status = 'approved' AND ref = ?1 AND km = ?2").bind(report.ref, report.km).all();
  return results.find((post) => meters(post, report) < 200)?.id;
}

// Однакові скарги разом.
async function listReports(env) {
  const { results } = await env.DB.prepare(
    'SELECT min(id) AS id, ref, km, lat, lon, kind, min(source) AS source, count(*) AS n FROM reports GROUP BY ref, km, lat, lon, kind ORDER BY n DESC, id LIMIT 200',
  ).all();
  for (const report of results) report.postId = await reported(env, report);
  return results;
}

// Закрити всі однакові скарги; remove відхиляє стовпчик і закриває всі скарги на нього.
async function closeReport(env, id, remove) {
  const report = await env.DB.prepare('SELECT ref, km, lat, lon, kind FROM reports WHERE id = ?1').bind(id).first();
  if (!report) return;
  if (remove) {
    const post = await reported(env, report);
    if (post) await env.DB.prepare("UPDATE posts SET status = 'rejected', auto = 0 WHERE id = ?1").bind(post).run();
    await dropPhotos(env);
  }
  await env.DB.prepare('DELETE FROM reports WHERE ref = ?1 AND km = ?2 AND lat = ?3 AND lon = ?4 AND (?5 IS NULL OR kind = ?5)')
    .bind(report.ref, report.km, report.lat, report.lon, remove ? null : report.kind).run();
}

// Повідомлення розробнику. Без імені та часу; контакт лише той, який людина написала сама.
async function addFeedback(body, env, from) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const contact = typeof body?.contact === 'string' ? body.contact.trim() : '';
  if (!text || text.length > 2000 || contact.length > 100) return json({ error: 'Напишіть повідомлення до 2000 знаків.' }, 400);
  if ((await count(env, `${today()}:feedbacks`)) > DAY_LIMITS.feedbacks) return json({ error: 'На сьогодні повідомлень досить, спробуйте завтра.' }, 429);
  const { n } = await env.DB.prepare('SELECT count(*) AS n FROM feedback').first();
  if (n >= FEEDBACK_LIMIT) return json({ error: 'Скринька заповнена, спробуйте пізніше.' }, 503);
  await env.DB.prepare('INSERT OR IGNORE INTO feedback (text, contact, sender) VALUES (?1, ?2, ?3)').bind(text, contact, from.slice(0, 12)).run();
  // Контакт у Telegram не йде: адмін побачить його на /admin.
  tell(env, `💬 Повідомлення розробнику${contact ? ' (з контактом)' : ''}:\n${text.slice(0, 500)}${text.length > 500 ? '…' : ''}`, { admin: true });
  return json({ ok: true });
}

const WITH_AUTHOR = `SELECT p.id, p.ref, p.km, p.lat, p.lon, p.sender, u.email,
  (SELECT a.email FROM users a WHERE a.id = p.approved_by) AS approver,
  (SELECT count(*) FROM posts r WHERE r.user_id = p.user_id AND r.status = 'rejected') AS rejected
  FROM posts p LEFT JOIN users u ON u.id = p.user_id`;

// Поки власник нічого не вибрав, згенеровані стовпчики показуються.
async function showGenerated(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'generated'").first().catch(() => null);
  return row?.value !== '0';
}

async function readBody(request, max = 20000) {
  if (Number(request.headers.get('content-length')) > max) return null;
  const text = await request.text();
  if (text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Помилки скриптів у браузері. Як і /visit, без власних заголовків, тож без preflight. Нічого людині не відповідаємо, крім «прийнято».
async function clientError(request, env) {
  const origin = request.headers.get('origin');
  if (!origin || !origins(env).includes(origin)) return json({ error: 'Запит не з цього сервісу.' }, 403);
  const cors = { 'access-control-allow-origin': origin, vary: 'Origin' };
  if (request.method !== 'POST') return json({ error: 'Такий запит не підтримується.' }, 405, cors);
  if (!(await allow(request, env, 'error')) || (await count(env, `${today()}:errors`)) > REPORTS_PER_DAY) return json({ error: 'Забагато запитів, спробуйте завтра.' }, 429, cors);
  await recordError(env, await readBody(request, 4000), {
    agent: request.headers.get('user-agent') ?? '',
    language: request.headers.get('accept-language') ?? '',
  });
  return json({ ok: true }, 200, cors);
}

// Відвідування та забрана згода. Без власних заголовків, тому без preflight.
async function visit(request, url, env) {
  const origin = request.headers.get('origin');
  if (!origin || !origins(env).includes(origin)) return json({ error: 'Запит не з цього сервісу.' }, 403);
  const cors = { 'access-control-allow-origin': origin, vary: 'Origin' };
  if (request.method !== 'POST') return json({ error: 'Такий запит не підтримується.' }, 405, cors);
  if (!(await allow(request, env, 'visit'))) return json({ error: 'Забагато запитів, спробуйте завтра.' }, 429, cors);
  const body = await readBody(request);
  if (url.pathname === '/visit/forget') await forgetDevice(env, body?.device);
  else {
    const from = await sender(request, env);
    const user = body?.token ? await session(body.token, env, 'app') : null;
    await record(env, body, {
      user,
      owner: !!user && isAdmin(env, user.email),
      sender: from,
      agent: request.headers.get('user-agent') ?? '',
      language: request.headers.get('accept-language') ?? '',
      country: request.headers.get('cf-ipcountry') ?? '',
      ref: REF,
      // Спершу межа адреси: інакше одна адреса вичерпала б спільну.
      fresh: async () => (await count(env, `${today()}:new:${from}`)) <= NEW_VISITORS_PER_ADDRESS
        && (await count(env, `${today()}:visitors`)) <= NEW_VISITORS_PER_DAY,
      room: async () => (await count(env, `${today()}:points`)) <= POINTS_PER_DAY,
    });
  }
  return json({ ok: true }, 200, cors);
}

async function isOwner(given, env) {
  if (String(env.ADMIN_KEY ?? '').length < 16) return false;
  const [a, b] = await Promise.all([digest(given), digest(env.ADMIN_KEY)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

// Скриня власника: переглянути чергу, схвалити, відхилити, забрати копію бази.
// Відхилене лишається в базі, тому те саме вдруге в чергу не потрапить.
async function admin(request, url, env) {
  if (request.method === 'GET' && url.pathname === '/admin') return adminPage({ google: googleReady(env), appUrl: env.APP_URL });
  const failed = `${today()}:denied:${await sender(request, env)}`;
  const spent = await env.DB.prepare('SELECT n FROM hits WHERE key = ?1').bind(failed).first();
  if (spent?.n >= DAY_LIMITS.denied) return json({ error: 'Забагато спроб, спробуйте завтра.' }, 429);
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  // Сеанс адміна (вхід через Google чи з паролем). ADMIN_KEY діє, лише якщо його задано.
  if (!(await isOwner(given, env)) && !(await session(given, env, 'admin'))) {
    await count(env, failed);
    return json({ error: 'Увійдіть знову.' }, 401);
  }
  if (request.method === 'GET' && url.pathname === '/admin/pending') {
    const { results } = await env.DB.prepare(`${WITH_AUTHOR} WHERE p.status = 'pending' ORDER BY p.ref, p.km LIMIT 500`).all();
    await markPhotos(env, results);
    // Той самий кілометр, що вже схвалений в іншому місці: привід придивитися.
    const { results: twins } = await env.DB.prepare(
      "SELECT p.id, a.lat, a.lon FROM posts p JOIN posts a ON a.ref = p.ref AND a.km = p.km AND a.status = 'approved' WHERE p.status = 'pending' LIMIT 2000",
    ).all();
    for (const post of results) {
      const away = twins.filter((t) => t.id === post.id).map((t) => meters(post, t));
      if (away.length) post.twin = Math.round(Math.min(...away));
    }
    // Число, що суперечить схваленим сусідам тієї самої траси: можливо, невірне.
    const known = new Map();
    for (const post of results) {
      if (!known.has(post.ref)) known.set(post.ref, known.size < 60 ? await env.DB.prepare("SELECT km, lat, lon FROM posts WHERE status = 'approved' AND ref = ?1 LIMIT 20000").bind(post.ref).all().then((r) => r.results) : []);
      const found = doubt(post, known.get(post.ref));
      if (found) post.doubt = found;
    }
    return json({ posts: results });
  }
  // Фото стовпчика будь-якого статусу, щоб вирішити, чи правильне число.
  if (request.method === 'GET' && url.pathname === '/admin/photo') {
    const id = url.searchParams.get('id') ?? '';
    const row = /^[1-9]\d{0,11}$/.test(id) && (await photosReady(env)) ? await env.DB.prepare('SELECT data FROM photos WHERE post_id = ?1').bind(Number(id)).first() : null;
    return row ? jpeg(row.data, 'no-store') : json({ error: 'Немає такого фото.' }, 404);
  }
  if (request.method === 'GET' && url.pathname === '/admin/stats') return json(await stats(env));
  if (request.method === 'GET' && url.pathname === '/admin/visitors') return json({ visitors: await listVisitors(env) });
  if (request.method === 'GET' && url.pathname === '/admin/visitor') return json(await visitorHistory(env, Number(url.searchParams.get('id')) || 0));
  if (request.method === 'POST' && url.pathname === '/admin/visitor/delete') {
    const id = (await readBody(request))?.id;
    if (!Number.isInteger(id)) return json({ error: 'Нічого не вибрано.' }, 400);
    await forgetVisitor(env, id);
    return json({ ok: true });
  }
  if (request.method === 'GET' && url.pathname === '/admin/reports') return json({ reports: await listReports(env) });
  if (request.method === 'POST' && url.pathname === '/admin/report') {
    const { id, remove } = (await readBody(request)) ?? {};
    if (!Number.isInteger(id)) return json({ error: 'Нічого не вибрано.' }, 400);
    await closeReport(env, id, remove === true);
    return json({ ok: true });
  }
  if (request.method === 'GET' && url.pathname === '/admin/feedback') {
    const { results } = await env.DB.prepare('SELECT id, text, contact, created FROM feedback ORDER BY id DESC LIMIT ?1').bind(FEEDBACK_LIMIT).all();
    return json({ messages: results });
  }
  if (request.method === 'POST' && url.pathname === '/admin/feedback/delete') {
    const { id } = (await readBody(request)) ?? {};
    if (!Number.isInteger(id)) return json({ error: 'Нічого не вибрано.' }, 400);
    await env.DB.prepare('DELETE FROM feedback WHERE id = ?1').bind(id).run();
    return json({ ok: true });
  }
  if (request.method === 'GET' && url.pathname === '/admin/errors') return json({ errors: await listErrors(env) });
  if (request.method === 'POST' && url.pathname === '/admin/error/delete') {
    const { id } = (await readBody(request)) ?? {};
    if (!Number.isInteger(id)) return json({ error: 'Нічого не вибрано.' }, 400);
    await forgetError(env, id);
    return json({ ok: true });
  }
  // Схвалені без власника (від довірених): для вибіркової перевірки.
  if (request.method === 'GET' && url.pathname === '/admin/auto') {
    const { results } = await env.DB.prepare(`${WITH_AUTHOR} WHERE p.status = 'approved' AND p.auto = 1 ORDER BY p.id DESC LIMIT 100`).all();
    return json({ posts: await markPhotos(env, results) });
  }
  if (request.method === 'GET' && url.pathname === '/admin/users') {
    const { results } = await env.DB.prepare(`SELECT u.id, u.email, u.status,
      coalesce(sum(p.status = 'approved'), 0) AS approved, coalesce(sum(p.status = 'rejected'), 0) AS rejected, coalesce(sum(p.status = 'pending'), 0) AS pending
      FROM users u LEFT JOIN posts p ON p.user_id = u.id GROUP BY u.id ORDER BY rejected DESC, pending DESC, u.id DESC LIMIT 500`).all();
    return json({ users: results });
  }
  if (request.method === 'POST' && url.pathname === '/admin/user') {
    const { id, status: to } = (await readBody(request)) ?? {};
    if (!Number.isInteger(id) || !['normal', 'trusted', 'blocked'].includes(to)) return json({ error: 'Невірний статус.' }, 400);
    await env.DB.prepare('UPDATE users SET status = ?1 WHERE id = ?2').bind(to, id).run();
    // Блокування відхиляє й те, що ще чекає в черзі.
    if (to === 'blocked') {
      await env.DB.prepare("UPDATE posts SET status = 'rejected' WHERE user_id = ?1 AND status = 'pending'").bind(id).run();
      await dropPhotos(env);
      await env.DB.prepare("UPDATE fuel SET status = 'rejected' WHERE user_id = ?1 AND status = 'pending'").bind(id).run();
      await env.DB.prepare("UPDATE signs SET status = 'rejected' WHERE user_id = ?1 AND status = 'pending'").bind(id).run();
    }
    return json({ ok: true });
  }
  if (url.pathname === '/admin/settings') {
    if (request.method === 'POST') {
      const body = await readBody(request);
      if (typeof body?.generated !== 'boolean') return json({ error: 'Невірне налаштування.' }, 400);
      await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('generated', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1").bind(body.generated ? '1' : '0').run();
    }
    return json({ generated: await showGenerated(env) });
  }
  if (request.method === 'GET' && url.pathname === '/admin/approved') {
    const { results } = await env.DB.prepare("SELECT id, ref, km, lat, lon FROM posts WHERE status = 'approved' AND ref = ?1 ORDER BY km LIMIT 500").bind(url.searchParams.get('ref') ?? '').all();
    return json({ posts: await markPhotos(env, results) });
  }
  // Фото в копію не входять: вони є в щоденних копіях самої бази, а JSON із ними був би величезним.
  if (request.method === 'GET' && url.pathname === '/admin/export') {
    const { results } = await env.DB.prepare('SELECT id, ref, km, lat, lon, status FROM posts ORDER BY ref, km').all();
    const { results: fuel } = await env.DB.prepare('SELECT id, lat, lon, name, status FROM fuel ORDER BY id').all();
    const { results: signs } = await env.DB.prepare('SELECT id, code, lat, lon, name, status, course FROM signs LEFT JOIN sign_courses ON sign_id = id ORDER BY id').all();
    return json({ posts: results, fuel, signs });
  }
  if (request.method === 'GET' && url.pathname === '/admin/signs') {
    const wanted = url.searchParams.get('status') === 'approved' ? 'approved' : 'pending';
    const { results } = await env.DB.prepare('SELECT s.id, s.code, s.lat, s.lon, s.name, s.sender, c.course, u.email FROM signs s LEFT JOIN sign_courses c ON c.sign_id = s.id LEFT JOIN users u ON u.id = s.user_id WHERE s.status = ?1 ORDER BY s.id DESC LIMIT 500').bind(wanted).all();
    return json({ signs: results });
  }
  const signStatus = { '/admin/signs/approve': 'approved', '/admin/signs/delete': 'rejected' }[url.pathname];
  if (request.method === 'POST' && signStatus) {
    const ids = (await readBody(request))?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) return json({ error: 'Нічого не вибрано.' }, 400);
    await env.DB.prepare('UPDATE signs SET status = ?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(signStatus, JSON.stringify(ids)).run();
    return json({ ok: true, count: ids.length });
  }
  // Заправки від людей: черга або схвалені (останні 500).
  if (request.method === 'GET' && url.pathname === '/admin/fuel') {
    const wanted = url.searchParams.get('status') === 'approved' ? 'approved' : 'pending';
    const { results } = await env.DB.prepare('SELECT f.id, f.lat, f.lon, f.name, f.sender, u.email FROM fuel f LEFT JOIN users u ON u.id = f.user_id WHERE f.status = ?1 ORDER BY f.id DESC LIMIT 500').bind(wanted).all();
    return json({ stations: results });
  }
  const fuelStatus = { '/admin/fuel/approve': 'approved', '/admin/fuel/delete': 'rejected' }[url.pathname];
  if (request.method === 'POST' && fuelStatus) {
    const ids = (await readBody(request))?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) return json({ error: 'Нічого не вибрано.' }, 400);
    await env.DB.prepare('UPDATE fuel SET status = ?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(fuelStatus, JSON.stringify(ids)).run();
    return json({ ok: true, count: ids.length });
  }
  const status = { '/admin/approve': 'approved', '/admin/delete': 'rejected' }[url.pathname];
  if (request.method === 'POST' && status) {
    const ids = (await readBody(request))?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) return json({ error: 'Нічого не вибрано.' }, 400);
    // Одним запитом: на безкоштовному тарифі кількість запитів за виклик обмежена.
    await env.DB.prepare('UPDATE posts SET status = ?1, auto = 0 WHERE id IN (SELECT value FROM json_each(?2))').bind(status, JSON.stringify(ids)).run();
    // Разом із відхиленим стовпчиком зникає і його фото.
    if (status === 'rejected') await dropPhotos(env);
    return json({ ok: true, count: ids.length });
  }
  return json({ error: 'Немає такої сторінки.' }, 404);
}

export default {
  limits: DAY_LIMITS,
  postBody: POST_BODY,
  network,
  hashPassword,
  isAdmin,
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!env.SALT) return json({ error: 'Сервер не налаштований: немає SALT.' }, 500);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(request, url, env);
      if (url.pathname.startsWith('/auth/')) return await auth(request, url, env);
      if (url.pathname === '/visit' || url.pathname === '/visit/forget') return await visit(request, url, env);
      if (url.pathname === '/error') return await clientError(request, env);
      if (url.pathname === '/config') {
        const from = request.headers.get('origin');
        if (!from || !origins(env).includes(from)) return json({ error: 'Запит не з цього сервісу.' }, 403);
        return json({ signin: googleReady(env), generated: await showGenerated(env) }, 200, { 'access-control-allow-origin': from, vary: 'Origin' });
      }
      const report = url.pathname === '/reports';
      const feedback = url.pathname === '/feedback';
      const photo = url.pathname === '/posts/photo';
      const geo = ['/geocode', '/suggest', '/reverse'].includes(url.pathname);
      const fuel = url.pathname === '/fuel';
      const signs = url.pathname === '/signs';
      if (url.pathname !== '/posts' && !fuel && !signs && !report && !feedback && !photo && !geo) return json({ error: 'Немає такої сторінки.' }, 404);

      // Браузер завжди повідомляє, з якого сайту запит. Це не захист від програм, а бар’єр від чужих сайтів.
      const origin = request.headers.get('origin');
      if (!origin || !origins(env).includes(origin)) return json({ error: 'Запит не з цього сервісу.' }, 403);
      const cors = { 'access-control-allow-origin': origin, vary: 'Origin' };
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
      }
      if (request.method !== 'POST' && (report || feedback || request.method !== 'GET')) return json({ error: 'Такий запит не підтримується.' }, 405, cors);
      if ((photo || geo) && request.method !== 'GET') return json({ error: 'Такий запит не підтримується.' }, 405, cors);
      const kind = signs ? (request.method === 'GET' ? 'signread' : 'sign') : fuel ? (request.method === 'GET' ? 'fuelread' : 'fuel') : report ? 'report' : feedback ? 'feedback' : photo ? 'view' : url.pathname === '/suggest' ? 'suggest' : geo ? 'geo' : request.method === 'GET' ? 'read' : 'write';
      if (!(await allow(request, env, kind))) return json({ error: 'Забагато запитів, спробуйте завтра.' }, 429, cors);

      let response;
      if (geo) {
        response = await geocode(url, env);
      } else if (signs) {
        response = request.method === 'GET' ? await readSigns(url, env) : await addSign(await readBody(request), env, await sender(request, env));
      } else if (fuel) {
        response = request.method === 'GET' ? await readFuel(url, env) : await addFuel(await readBody(request), env, await sender(request, env));
      } else if (photo) {
        response = await readPhoto(url, env);
      } else if (feedback) {
        response = await addFeedback(await readBody(request), env, await sender(request, env));
      } else if (report) {
        response = await addReport(await readBody(request), env, await sender(request, env));
      } else if (kind === 'read') {
        const { posts, error } = await readPosts(url, env);
        response = error ? json({ error }, 400) : json({ posts });
      } else if (Number(request.headers.get('content-length')) > POST_BODY) {
        // Найчастіше це завелике фото: стовпчик можна надіслати знову без нього.
        response = json({ error: 'Фото має бути JPEG до 400 КБ.', badPhoto: true }, 413);
      } else {
        response = await addPost(await readBody(request, POST_BODY), env, await sender(request, env));
        // Вчорашні лічильники більше не потрібні.
        await env.DB.prepare('DELETE FROM hits WHERE key < ?1').bind(today()).run();
      }
      for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
      return response;
    } catch (error) {
      console.error(error);
      tell(env, `🔥 Помилка сервера: ${String(error?.message ?? error).slice(0, 200)}`, { key: `error:${String(error?.message).slice(0, 80)}`, every: 10 * 60 * 1000 });
      return json({ error: 'Помилка сервера.' }, 500);
    }
  },
};
