// Сервер спільної бази стовпчиків (Cloudflare Worker + D1). Один файл, щоб його можна було
// вставити в редактор на сайті Cloudflare. Як запустити: server/README.md.
//
// Жоден відкритий запит не віддає всю базу: лише стовпчики поблизу місця або кілометра,
// а кількість запитів з однієї адреси за добу обмежена. Нове бачать усі лише після схвалення.
// Вхід через Google необов'язковий: працює, коли задані GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
// ADMIN_EMAIL і APP_URL.
// У головному модулі Workers не можна мати інших експортів, крім default.

const NEAR_ROAD = 40000; // м: стовпчики траси біля місця
const NEAR_ANY = 17000; // м: будь-які поблизу, коли траси поруч немає
const NEAR_KM = 41; // км: стовпчики траси біля вказаного кілометра
const LIMIT = 90;
const LIMIT_KM = 20;
const PENDING_LIMIT = 1000;
// На адресу за добу; total: нові записи від усіх разом, щоб чергу не можна було засипати.
const DAY_LIMITS = { read: 250, write: 60, denied: 20, total: 300, login: 20, users: 200, user: 100 };
const SESSION_SECONDS = { app: 180 * 86400, admin: 7 * 86400 };
const LOGIN_SECONDS = 600; // стільки є на сторінку Google
const GRANT_SECONDS = 120; // стільки живе одноразовий код після повернення

const REF = /^([МНР]-\d\d(-\d\d)?|[ТОС]-\d\d-\d\d(-\d\d)?)$/;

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

const ownerEmail = (env) => String(env.ADMIN_EMAIL ?? '').trim().toLowerCase();
const googleReady = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.APP_URL && ownerEmail(env));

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

// Хто за ключем сеансу. Права власника перевіряються за поштою щоразу, а не лише під час входу.
async function session(token, env, scope) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
  const user = await env.DB.prepare('SELECT u.id, u.email, u.status FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?1 AND s.scope = ?2 AND s.expires > ?3')
    .bind(await fingerprint(token), scope, now()).first();
  if (!user || (scope === 'admin' && user.email !== ownerEmail(env))) return null;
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
  if (login.scope === 'admin' && who.email !== ownerEmail(env)) return fail('not-owner');
  const known = await env.DB.prepare('SELECT id FROM users WHERE sub = ?1').bind(who.sub).first();
  if (!known && who.email !== ownerEmail(env) && (await count(env, `${today()}:users`)) > DAY_LIMITS.users) return fail('busy');
  const banned = !known && (await env.DB.prepare('SELECT hash FROM banned WHERE hash = ?1').bind(await fingerprint(`${env.SALT}:${who.sub}`)).first());
  const user = await env.DB.prepare('INSERT INTO users (sub, email, status) VALUES (?1, ?2, ?3) ON CONFLICT(sub) DO UPDATE SET email = ?2 RETURNING id')
    .bind(who.sub, who.email, banned ? 'blocked' : 'normal').first();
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
  const token = secret();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?1').bind(now()).run();
  await env.DB.prepare('INSERT INTO sessions (hash, user_id, scope, expires) VALUES (?1, ?2, ?3, ?4)')
    .bind(await fingerprint(token), login.user_id, login.scope, now() + SESSION_SECONDS[login.scope]).run();
  return { token, email: user.email, status: user.status };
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
    for (const table of ['sessions', 'logins']) await env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(user.id).run();
    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(user.id).run();
    return json({ ok: true }, 200, cors);
  }
  const { results } = await env.DB.prepare('SELECT status, count(*) AS n FROM posts WHERE user_id = ?1 GROUP BY status').bind(user.id).all();
  const many = (status) => results.find((row) => row.status === status)?.n ?? 0;
  // Стовпчики власника схвалюються самі, тож для нього статус такий самий, як у довіреного.
  const status = user.email === ownerEmail(env) ? 'trusted' : user.status;
  return json({ email: user.email, status, approved: many('approved'), rejected: many('rejected'), pending: many('pending') }, 200, cors);
}

async function readPosts(url, env) {
  const ref = url.searchParams.get('ref');
  if (ref !== null && !REF.test(ref)) return { error: 'Незрозумілий номер траси.' };
  const km = number(url.searchParams.get('km'), 0, 2000);
  if (ref && km !== null) {
    // Округлюємо, щоб запитом не можна було вирізати вужчі шматки.
    const middle = Math.round(km);
    const { results } = await env.DB.prepare(
      "SELECT ref, km, lat, lon FROM posts WHERE status = 'approved' AND ref = ?1 AND km BETWEEN ?2 AND ?3 ORDER BY abs(km - ?4) LIMIT ?5",
    ).bind(ref, middle - NEAR_KM, middle + NEAR_KM, middle, LIMIT_KM).all();
    return { posts: results };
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
  const query = `SELECT ref, km, lat, lon FROM posts WHERE status = 'approved' AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4${ref ? ' AND ref = ?8' : ''}
    ORDER BY (lat - ?5) * (lat - ?5) + (lon - ?6) * (lon - ?6) * ?7 LIMIT ${LIMIT}`;
  const { results } = await env.DB.prepare(query).bind(...box, center.lat, center.lon, squeeze, ...(ref ? [ref] : [])).all();
  return { posts: results.filter((post) => meters(center, post) <= radius) };
}

async function addPost(body, env, from) {
  const { ref } = body ?? {};
  const km = typeof body?.km === 'number' ? number(body.km, 0, 2000) : null;
  const lat = typeof body?.lat === 'number' ? number(body.lat, 44, 53) : null;
  const lon = typeof body?.lon === 'number' ? number(body.lon, 22, 41) : null;
  if (typeof ref !== 'string' || !REF.test(ref) || km === null || lat === null || lon === null) {
    return json({ error: 'Перевірте трасу, кілометр і місце.' }, 400);
  }
  // Застарілий ключ сеансу не заважає надіслати: стовпчик піде як від гостя.
  const user = body.token ? await session(body.token, env, 'app') : null;
  const out = body.token && !user ? { signedOut: true } : {};
  if (user?.status === 'blocked') return json({ error: 'Надсилання для вас вимкнене.', blocked: true }, 403);
  const owner = !!user && user.email === ownerEmail(env);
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
    if (trusted && !elsewhere && waiting) await env.DB.prepare("UPDATE posts SET status = 'approved', auto = 1, approved_by = ?2 WHERE id = ?1").bind(waiting.id, user.id).run();
    return json({ ok: true, known: true, ...out });
  }
  if ((await count(env, `${today()}:total`)) > DAY_LIMITS.total) return json({ error: 'На сьогодні нових стовпчиків досить, спробуйте завтра.' }, 429);
  const approved = trusted && !elsewhere;
  if (!approved) {
    const waiting = await env.DB.prepare("SELECT count(*) AS n FROM posts WHERE status = 'pending'").first();
    if (waiting.n >= PENDING_LIMIT) return json({ error: 'Черга на перевірку заповнена, спробуйте пізніше.' }, 503);
  }
  await env.DB.prepare('INSERT INTO posts (ref, km, lat, lon, status, sender, user_id, auto, approved_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(ref, km, lat, lon, approved ? 'approved' : 'pending', from.slice(0, 6), user?.id ?? null, approved ? 1 : 0, approved ? user.id : null).run();
  return json({ ok: true, ...out });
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

async function readBody(request) {
  if (Number(request.headers.get('content-length')) > 20000) return null;
  const text = await request.text();
  if (text.length > 20000) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function isOwner(given, env) {
  if (String(env.ADMIN_KEY ?? '').length < 16) return false;
  const [a, b] = await Promise.all([digest(given), digest(env.ADMIN_KEY)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

// Скриня власника: переглянути чергу, схвалити, відхилити, забрати копію бази.
// Відхилене лишається в базі, тому те саме вдруге в чергу не потрапить.
async function admin(request, url, env) {
  if (request.method === 'GET' && url.pathname === '/admin') return adminPage(env);
  const failed = `${today()}:denied:${await sender(request, env)}`;
  const spent = await env.DB.prepare('SELECT n FROM hits WHERE key = ?1').bind(failed).first();
  if (spent?.n >= DAY_LIMITS.denied) return json({ error: 'Забагато спроб, спробуйте завтра.' }, 429);
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  // Власник: запасний ключ або сеанс входу через Google з його поштою.
  if (!(await isOwner(given, env)) && !(await session(given, env, 'admin'))) {
    await count(env, failed);
    return json({ error: 'Невірний ключ.' }, 401);
  }
  if (request.method === 'GET' && url.pathname === '/admin/pending') {
    const { results } = await env.DB.prepare(`${WITH_AUTHOR} WHERE p.status = 'pending' ORDER BY p.ref, p.km LIMIT 500`).all();
    // Той самий кілометр, що вже схвалений в іншому місці: привід придивитися.
    const { results: twins } = await env.DB.prepare(
      "SELECT p.id, a.lat, a.lon FROM posts p JOIN posts a ON a.ref = p.ref AND a.km = p.km AND a.status = 'approved' WHERE p.status = 'pending' LIMIT 2000",
    ).all();
    for (const post of results) {
      const away = twins.filter((t) => t.id === post.id).map((t) => meters(post, t));
      if (away.length) post.twin = Math.round(Math.min(...away));
    }
    return json({ posts: results });
  }
  // Схвалені без власника (від довірених): для вибіркової перевірки.
  if (request.method === 'GET' && url.pathname === '/admin/auto') {
    const { results } = await env.DB.prepare(`${WITH_AUTHOR} WHERE p.status = 'approved' AND p.auto = 1 ORDER BY p.id DESC LIMIT 100`).all();
    return json({ posts: results });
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
    if (to === 'blocked') await env.DB.prepare("UPDATE posts SET status = 'rejected' WHERE user_id = ?1 AND status = 'pending'").bind(id).run();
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
    return json({ posts: results });
  }
  if (request.method === 'GET' && url.pathname === '/admin/export') {
    const { results } = await env.DB.prepare('SELECT id, ref, km, lat, lon, status FROM posts ORDER BY ref, km').all();
    return json({ posts: results });
  }
  const status = { '/admin/approve': 'approved', '/admin/delete': 'rejected' }[url.pathname];
  if (request.method === 'POST' && status) {
    const ids = (await readBody(request))?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) return json({ error: 'Нічого не вибрано.' }, 400);
    // Одним запитом: на безкоштовному тарифі кількість запитів за виклик обмежена.
    await env.DB.prepare('UPDATE posts SET status = ?1, auto = 0 WHERE id IN (SELECT value FROM json_each(?2))').bind(status, JSON.stringify(ids)).run();
    return json({ ok: true, count: ids.length });
  }
  return json({ error: 'Немає такої сторінки.' }, 404);
}

export default {
  limits: DAY_LIMITS,
  network,
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!env.SALT) return json({ error: 'Сервер не налаштований: немає SALT.' }, 500);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(request, url, env);
      if (url.pathname.startsWith('/auth/')) return await auth(request, url, env);
      if (url.pathname === '/config') {
        const from = request.headers.get('origin');
        if (!from || !origins(env).includes(from)) return json({ error: 'Запит не з цього сервісу.' }, 403);
        return json({ signin: googleReady(env), generated: await showGenerated(env) }, 200, { 'access-control-allow-origin': from, vary: 'Origin' });
      }
      if (url.pathname !== '/posts') return json({ error: 'Немає такої сторінки.' }, 404);

      // Браузер завжди повідомляє, з якого сайту запит. Це не захист від програм, а бар’єр від чужих сайтів.
      const origin = request.headers.get('origin');
      if (!origin || !origins(env).includes(origin)) return json({ error: 'Запит не з цього сервісу.' }, 403);
      const cors = { 'access-control-allow-origin': origin, vary: 'Origin' };
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
      }
      if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Такий запит не підтримується.' }, 405, cors);
      const kind = request.method === 'GET' ? 'read' : 'write';
      if (!(await allow(request, env, kind))) return json({ error: 'Забагато запитів, спробуйте завтра.' }, 429, cors);

      let response;
      if (kind === 'read') {
        const { posts, error } = await readPosts(url, env);
        response = error ? json({ error }, 400) : json({ posts });
      } else {
        response = await addPost(await readBody(request), env, await sender(request, env));
        // Вчорашні лічильники більше не потрібні.
        await env.DB.prepare('DELETE FROM hits WHERE key < ?1').bind(today()).run();
      }
      for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
      return response;
    } catch (error) {
      console.error(error);
      return json({ error: 'Помилка сервера.' }, 500);
    }
  },
};

function adminPage(env) {
  const google = googleReady(env);
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const page = `<!doctype html>
<html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Траса 247: перевірка стовпчиків</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 640px; margin: 0 auto; padding: 16px; }
input, button { font: inherit; padding: 10px 14px; }
li { display: flex; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid #ddd; }
ul { list-style: none; padding: 0; }
.row { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
.keep { display: flex; gap: 8px; align-items: center; width: 100%; }
</style>
<h1>Нові стовпчики</h1>
${google ? '<div class="row"><button id="google" type="button">Увійти через Google</button></div>' : ''}
<details${google ? '' : ' open'}><summary>Ключ власника${google ? ' (запасний вхід)' : ''}</summary>
<form id="login" class="row"><input id="key" type="password" autocomplete="current-password" placeholder="Ключ власника" required><button>Показати чергу</button><label class="keep"><input id="keep" type="checkbox"> Запам'ятати на цьому пристрої</label></form>
</details>
<p id="status"></p>
<div id="tools" hidden>
  <form id="find" class="row"><input id="road" placeholder="Траса, напр. М-06" autocomplete="off"><button>Показати схвалені</button></form>
  <div class="row"><button id="queue" type="button">Черга</button><button id="auto" type="button">Схвалені самі</button><button id="users" type="button">Користувачі</button></div>
  <label class="keep"><input id="generated" type="checkbox"> Показувати всім згенеровані стовпчики</label>
  <div class="row" id="actions"><button id="all" type="button">Вибрати всі</button><button id="approve" type="button">Схвалити вибрані</button><button id="remove" type="button">Відхилити вибрані</button></div>
  <ul id="list"></ul>
  <div class="row"><button id="export" type="button">Завантажити копію бази</button><button id="signout" type="button" hidden>Вийти</button></div>
</div>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
const STORE = 'trasa247:admin-key';
const SESSION = 'trasa247:admin-session';
const VERIFIER = 'trasa247:admin-verifier';
let key = '';
async function call(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + key },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  // Ключ чи сеанс уже не діє: збережене більше не пробуємо, щоб не витратити спроби.
  if (response.status === 401) for (const name of [STORE, SESSION]) if (localStorage.getItem(name) === key) localStorage.removeItem(name);
  if (!response.ok) throw new Error(data.error);
  return data;
}
const say = (text) => { $('status').textContent = text; };
const STATUSES = { normal: 'звичайний', trusted: 'довірений', blocked: 'заблокований' };
function renderUsers(users) {
  $('actions').hidden = true;
  $('list').replaceChildren(...users.map((user) => {
    const item = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = user.email + ': схвалено ' + user.approved + ', відхилено ' + user.rejected + ', чекає ' + user.pending;
    const select = document.createElement('select');
    for (const [value, label] of Object.entries(STATUSES)) select.add(new Option(label, value, false, value === user.status));
    select.addEventListener('change', guard(async () => {
      await call('/admin/user', { id: user.id, status: select.value });
      say(user.email + ': ' + STATUSES[select.value]);
    }));
    item.append(text, select);
    return item;
  }));
}
function render(posts) {
  $('actions').hidden = false;
  $('list').replaceChildren(...posts.map((post) => {
    const item = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = post.id;
    box.dataset.sender = post.sender || '';
    const text = document.createElement('span');
    text.textContent = post.ref + ', ' + post.km + ' км';
    if (post.email) text.textContent += ', ' + post.email + (post.rejected ? ' (відхилено раніше: ' + post.rejected + ')' : '');
    if (post.approver && post.approver !== post.email) text.textContent += ', підтвердив ' + post.approver;
    if (post.twin !== undefined) text.textContent += ' (увага: такий кілометр уже є за ' + post.twin + ' м)';
    const map = document.createElement('a');
    map.href = 'https://www.openstreetmap.org/?mlat=' + post.lat + '&mlon=' + post.lon + '#map=16/' + post.lat + '/' + post.lon;
    map.target = '_blank';
    map.rel = 'noreferrer';
    map.textContent = 'на карті';
    item.append(box, text, map);
    if (post.sender) {
      // Позначає все від того самого відправника за той день.
      const same = document.createElement('button');
      same.type = 'button';
      same.textContent = 'від ' + post.sender;
      same.addEventListener('click', () => {
        for (const other of $('list').querySelectorAll('input')) if (other.dataset.sender === post.sender) other.checked = true;
      });
      item.append(same);
    }
    return item;
  }));
}
async function refresh() {
  const { posts } = await call('/admin/pending');
  $('tools').hidden = false;
  const signed = localStorage.getItem(SESSION) === key;
  $('signout').hidden = !signed;
  if ($('google')) $('google').hidden = signed;
  say(posts.length ? 'Чекають перевірки: ' + posts.length : 'Черга порожня.');
  render(posts);
  $('generated').checked = (await call('/admin/settings')).generated;
}
const guard = (work) => async (event) => {
  event.preventDefault();
  try { await work(); } catch (error) { say(error.message); }
};
// Зберігаємо лише ключ, з яким черга вже відкрилася. Знята галочка стирає його одразу.
function remember() {
  if (!$('keep').checked) localStorage.removeItem(STORE);
  else if (!$('tools').hidden && $('key').value === key) localStorage.setItem(STORE, key);
}
$('login').addEventListener('submit', guard(async () => { key = $('key').value; await refresh(); remember(); }));
$('keep').addEventListener('change', remember);
$('find').addEventListener('submit', guard(async () => {
  const { posts } = await call('/admin/approved?ref=' + encodeURIComponent($('road').value.trim()));
  say('Схвалених на цій трасі: ' + posts.length);
  render(posts);
}));
$('all').addEventListener('click', () => { for (const box of $('list').querySelectorAll('input')) box.checked = true; });
const act = (path) => guard(async () => {
  const ids = [...$('list').querySelectorAll('input:checked')].map((box) => Number(box.value));
  await call(path, { ids });
  await refresh();
});
$('queue').addEventListener('click', guard(refresh));
$('auto').addEventListener('click', guard(async () => {
  const { posts } = await call('/admin/auto');
  say('Останні схвалені без вас: ' + posts.length);
  render(posts);
}));
$('users').addEventListener('click', guard(async () => {
  const { users } = await call('/admin/users');
  say(users.length ? 'Користувачів: ' + users.length : 'Ще ніхто не входив.');
  renderUsers(users);
}));
$('generated').addEventListener('change', async () => {
  try {
    const { generated } = await call('/admin/settings', { generated: $('generated').checked });
    say(generated ? 'Згенеровані стовпчики показуються.' : 'Згенеровані стовпчики сховані.');
  } catch (error) { say(error.message); }
});
$('approve').addEventListener('click', act('/admin/approve'));
$('remove').addEventListener('click', act('/admin/delete'));
$('export').addEventListener('click', guard(async () => {
  const data = await call('/admin/export');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  link.download = 'trasa247-baza.json';
  link.click();
}));
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const post = async (path, body) => {
  const response = await fetch(path, { method: 'POST', body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
};
$('google')?.addEventListener('click', guard(async () => {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  localStorage.setItem(VERIFIER, verifier);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.assign('/auth/start?to=admin&c=' + challenge);
}));
$('signout').addEventListener('click', guard(async () => {
  await post('/auth/logout', { token: key });
  localStorage.removeItem(SESSION);
  location.reload();
}));
const REASONS = { 'not-owner': 'Це не обліковий запис власника.', cancelled: 'Вхід скасовано.', google: 'Google не підтвердив вхід, спробуйте ще раз.', busy: 'Забагато нових користувачів, спробуйте завтра.' };
async function start() {
  const back = new URLSearchParams(location.hash.slice(1));
  // Одноразовий дозвіл прибираємо з адреси відразу.
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (back.get('signin-error')) say(REASONS[back.get('signin-error')] ?? 'Вхід не вдався.');
  if (back.get('signin')) {
    const { token } = await post('/auth/redeem', { grant: back.get('signin'), verifier: localStorage.getItem(VERIFIER) ?? '' });
    localStorage.removeItem(VERIFIER);
    localStorage.setItem(SESSION, token);
  }
  const signed = localStorage.getItem(SESSION);
  const saved = localStorage.getItem(STORE);
  if (saved) {
    $('key').value = saved;
    $('keep').checked = true;
  }
  if (!signed && !saved) return;
  key = signed || saved;
  try {
    await refresh();
  } catch (error) {
    // Сеанс входу прострочений (його вже стерто): пробуємо збережений ключ.
    if (!signed || !saved || localStorage.getItem(SESSION)) throw error;
    key = saved;
    await refresh();
  }
}
start().catch((error) => say(error.message));
</script>
</html>`;
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}
