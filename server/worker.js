// Сервер спільної бази стовпчиків (Cloudflare Worker + D1). Один файл, щоб його можна було
// вставити в редактор на сайті Cloudflare. Як запустити: server/README.md.
//
// Жоден відкритий запит не віддає всю базу: лише стовпчики поблизу місця або кілометра,
// а кількість запитів з однієї адреси за добу обмежена. Нове бачать усі лише після схвалення.
// У головному модулі Workers не можна мати інших експортів, крім default.

const NEAR_ROAD = 40000; // м: стовпчики траси біля місця
const NEAR_ANY = 17000; // м: будь-які поблизу, коли траси поруч немає
const NEAR_KM = 41; // км: стовпчики траси біля вказаного кілометра
const LIMIT = 90;
const LIMIT_KM = 20;
const PENDING_LIMIT = 1000;
// На адресу за добу; total: нові записи від усіх разом, щоб чергу не можна було засипати.
const DAY_LIMITS = { read: 250, write: 60, denied: 20, total: 300 };

const REF = /^([МНР]-\d\d|[ТОС]-\d\d-\d\d(-\d\d)?)$/;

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
  const { results } = await env.DB.prepare('SELECT lat, lon FROM posts WHERE ref = ?1 AND km = ?2').bind(ref, km).all();
  if (results.some((post) => meters(post, { lat, lon }) < 200)) return json({ ok: true, known: true });
  if ((await count(env, `${today()}:total`)) > DAY_LIMITS.total) return json({ error: 'На сьогодні нових стовпчиків досить, спробуйте завтра.' }, 429);
  const waiting = await env.DB.prepare("SELECT count(*) AS n FROM posts WHERE status = 'pending'").first();
  if (waiting.n >= PENDING_LIMIT) return json({ error: 'Черга на перевірку заповнена, спробуйте пізніше.' }, 503);
  await env.DB.prepare("INSERT INTO posts (ref, km, lat, lon, status, sender) VALUES (?1, ?2, ?3, ?4, 'pending', ?5)").bind(ref, km, lat, lon, from.slice(0, 6)).run();
  return json({ ok: true });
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

async function isOwner(request, env) {
  if (String(env.ADMIN_KEY ?? '').length < 16) return false;
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  const [a, b] = await Promise.all([digest(given), digest(env.ADMIN_KEY)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

// Скриня власника: переглянути чергу, схвалити, відхилити, забрати копію бази.
// Відхилене лишається в базі, тому те саме вдруге в чергу не потрапить.
async function admin(request, url, env) {
  if (request.method === 'GET' && url.pathname === '/admin') return adminPage();
  const failed = `${today()}:denied:${await sender(request, env)}`;
  const spent = await env.DB.prepare('SELECT n FROM hits WHERE key = ?1').bind(failed).first();
  if (spent?.n >= DAY_LIMITS.denied) return json({ error: 'Забагато спроб, спробуйте завтра.' }, 429);
  if (!(await isOwner(request, env))) {
    await count(env, failed);
    return json({ error: 'Невірний ключ.' }, 401);
  }
  if (request.method === 'GET' && url.pathname === '/admin/pending') {
    const { results } = await env.DB.prepare("SELECT id, ref, km, lat, lon, sender FROM posts WHERE status = 'pending' ORDER BY ref, km LIMIT 500").all();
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
    await env.DB.prepare('UPDATE posts SET status = ?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(status, JSON.stringify(ids)).run();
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

function adminPage() {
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
<form id="login" class="row"><input id="key" type="password" autocomplete="current-password" placeholder="Ключ власника" required><button>Показати чергу</button><label class="keep"><input id="keep" type="checkbox"> Запам'ятати на цьому пристрої</label></form>
<p id="status"></p>
<div id="tools" hidden>
  <form id="find" class="row"><input id="road" placeholder="Траса, напр. М-06" autocomplete="off"><button>Показати схвалені</button></form>
  <div class="row"><button id="all" type="button">Вибрати всі</button><button id="approve" type="button">Схвалити вибрані</button><button id="remove" type="button">Відхилити вибрані</button></div>
  <ul id="list"></ul>
  <div class="row"><button id="export" type="button">Завантажити копію бази</button></div>
</div>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
const STORE = 'trasa247:admin-key';
let key = '';
async function call(path, ids) {
  const response = await fetch(path, {
    method: ids ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + key },
    body: ids ? JSON.stringify({ ids }) : undefined,
  });
  const data = await response.json();
  // Ключ змінили: збережений більше не пробуємо, щоб не витратити спроби.
  if (response.status === 401) localStorage.removeItem(STORE);
  if (!response.ok) throw new Error(data.error);
  return data;
}
const say = (text) => { $('status').textContent = text; };
function render(posts) {
  $('list').replaceChildren(...posts.map((post) => {
    const item = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = post.id;
    box.dataset.sender = post.sender || '';
    const text = document.createElement('span');
    text.textContent = post.ref + ', ' + post.km + ' км';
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
  say(posts.length ? 'Чекають перевірки: ' + posts.length : 'Черга порожня.');
  render(posts);
}
const guard = (work) => async (event) => {
  event.preventDefault();
  try { await work(); } catch (error) { say(error.message); }
};
// Зберігаємо лише ключ, з яким черга вже відкрилася. Знята галочка стирає його одразу.
function remember() {
  if (!$('keep').checked) localStorage.removeItem(STORE);
  else if (!$('tools').hidden) localStorage.setItem(STORE, key);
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
  await call(path, ids);
  await refresh();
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
const saved = localStorage.getItem(STORE);
if (saved) {
  key = $('key').value = saved;
  $('keep').checked = true;
  refresh().catch((error) => say(error.message));
}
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
