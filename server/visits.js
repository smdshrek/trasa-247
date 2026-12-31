// Статистика відвідувань для власника. IP-адреси не зберігаються.
// Без згоди людини записуються лише сам візит, вид пристрою й країна; зі згодою ще й місце,
// траса та кілометр. Усе старше за KEEP_DAYS видаляється.

export const KEEP_DAYS = 90;
const DAY = 86400;
const GAP = 1800; // с: після такої паузи це вже новий візит
const POINT_PAUSE = 20; // с: частіше точки одного відвідувача не пишемо
const DEVICE = /^[A-Za-z0-9_-]{22,64}$/;
const BOTS = /bot|crawl|spider|slurp|headless|lighthouse/i;
const MODES = ['drive', 'locate', 'mark'];
// Межі за добу, щоб базу не роздули й не заглушили чужі візити.
export const NEW_VISITORS_PER_DAY = 3000;
export const NEW_VISITORS_PER_ADDRESS = 100; // мобільні оператори садять багатьох на одну адресу
export const POINTS_PER_DAY = 30000;

const seconds = () => Math.floor(Date.now() / 1000);
const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

// Лише вид пристрою й браузера: повний User-Agent не зберігаємо.
export function describe(agent = '') {
  const first = (list) => list.find(([, pattern]) => pattern.test(agent))?.[0] ?? 'інше';
  return {
    device: first([['Android', /Android/], ['iPhone', /iPhone/], ['iPad', /iPad/], ['Windows', /Windows/], ['Mac', /Mac OS/], ['Linux', /Linux/]]),
    browser: first([['Edge', /Edg/], ['Opera', /OPR\//], ['Samsung', /SamsungBrowser/], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]),
  };
}

// Докладніше про пристрій лише для сповіщення власнику: версії системи й браузера та мова. Нічого з цього не зберігається,
// повний User-Agent теж. Модель Android є, лише коли браузер її називає (Chrome здебільшого пише «K»), iPhone моделі не називає.
export function details(agent = '', acceptLanguage = '') {
  const num = (pattern) => agent.match(pattern)?.[1];
  let system = '';
  let model = '';
  if (/Android/.test(agent)) {
    system = `Android ${num(/Android (\d+)/) ?? ''}`.trim();
    const name = num(/Android [\d.]+; ([^;)]+?)(?: Build|\))/)?.trim();
    if (name && name.length > 1 && !/^(K|Mobile)$/i.test(name)) model = name.slice(0, 40);
  } else if (/iPhone|iPad/.test(agent)) {
    const version = agent.match(/OS (\d+)[_.](\d+)/);
    system = `${/iPad/.test(agent) ? 'iPadOS' : 'iOS'}${version ? ` ${version[1]}.${version[2]}` : ''}`;
  } else if (/Windows/.test(agent)) {
    system = { '10.0': 'Windows 10/11', '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' }[num(/Windows NT (\d+\.\d+)/)] ?? 'Windows';
  } else if (/Mac OS/.test(agent)) system = 'macOS'; // версію в User-Agent браузери вже не вказують
  const browserVersion = num(/Edg\/(\d+)/) ?? num(/OPR\/(\d+)/) ?? num(/SamsungBrowser\/(\d+)/) ?? num(/(?:Firefox|FxiOS)\/(\d+)/) ?? num(/(?:Chrome|CriOS)\/(\d+)/) ?? num(/Version\/(\d+)/) ?? '';
  const language = String(acceptLanguage).split(',')[0].split(';')[0].trim();
  return { system, model, browserVersion, language: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(language) ? language : '' };
}

// Сповіщення власнику в Telegram (env.notify є лише на власному сервері). Збій сповіщення нічого не ламає.
function tell(env, text) {
  try {
    env.notify?.(text);
  } catch {
    // сповіщення не головне
  }
}
const MODE_TEXT = { drive: 'їде (режим водіння)', locate: 'визначив своє місце', mark: 'позначає стовпчик' };

const within = (value, min, max) => (typeof value === 'number' && value >= min && value <= max ? value : null);

function cleanPoint(point, ref) {
  const lat = within(point?.lat, -90, 90);
  const lon = within(point?.lon, -180, 180);
  if (lat === null || lon === null || !MODES.includes(point.mode)) return null;
  const road = typeof point.ref === 'string' && ref.test(point.ref) ? point.ref : null;
  const km = road ? within(point.km, 0, 2000) : null;
  const accuracy = within(point.accuracy, 0, 100000);
  return { lat, lon, ref: road, km, accuracy: accuracy === null ? null : Math.round(accuracy), mode: point.mode };
}

// who: user (або null), sender (добовий відбиток адреси), agent, country;
// fresh() і room() кажуть, чи є ще місце для нового відвідувача та нової точки.
export async function record(env, body, { user, owner = false, sender, agent, language = '', country, ref, fresh, room }, at = seconds()) {
  if (BOTS.test(agent)) return;
  const device = typeof body?.device === 'string' && DEVICE.test(body.device) ? await hash(`${env.SALT}:${body.device}`) : null;
  const userId = user?.id ?? null;
  // Зі згодою відвідувача впізнаємо між днями; без неї гість щодня новий.
  const unnamed = userId ? `u:${userId}` : `a:${await hash(`${sender}:${agent}`)}`;
  const key = device ? `d:${device}:${userId ?? 0}` : unnamed;
  const about = describe(agent);
  const land = /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : '';
  const app = body?.app === true ? 1 : 0;

  let newcomer = false;
  let visitor = await env.DB.prepare('SELECT id FROM visitors WHERE key = ?1').bind(key).first();
  // Згоду щойно дали: щойно записаний візит без згоди це та сама людина, а не ще один відвідувач.
  if (!visitor && device) {
    // Лише якщо там один візит: за спільною адресою під тим самим ключем можуть бути різні люди.
    visitor = await env.DB.prepare(
      'UPDATE visitors SET key = ?1 WHERE key = ?2 AND last > ?3 AND (SELECT count(*) FROM visits WHERE visitor_id = visitors.id) = 1 RETURNING id',
    ).bind(key, unnamed, at - GAP).first();
  }
  if (visitor) {
    await env.DB.prepare('UPDATE visitors SET last = ?2, device = ?3, browser = ?4, country = ?5, app = ?6 WHERE id = ?1')
      .bind(visitor.id, at, about.device, about.browser, land, app).run();
  } else {
    if (!(await fresh())) return;
    visitor = await env.DB.prepare(
      'INSERT INTO visitors (key, user_id, device, browser, country, app, first, last) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) ON CONFLICT(key) DO UPDATE SET last = ?7 RETURNING id',
    ).bind(key, userId, about.device, about.browser, land, app, at).first();
    newcomer = true;
  }
  // Хто це, для сповіщень: без пошти й адрес, лише вид пристрою, країна й чи це акаунт.
  const more = details(agent, language);
  const who = [
    owner ? 'адмін' : userId ? 'увійшов' : 'гість',
    more.system || about.device,
    more.model,
    `${about.browser}${more.browserVersion ? ` ${more.browserVersion}` : ''}`,
    land,
    more.language && `мова ${more.language}`,
    app && 'застосунок',
  ].filter(Boolean).join(' · ');

  const open = await env.DB.prepare('SELECT id, started FROM visits WHERE visitor_id = ?1 AND seen > ?2 ORDER BY seen DESC LIMIT 1').bind(visitor.id, at - GAP).first();
  const started = open?.started ?? at;
  if (open) await env.DB.prepare('UPDATE visits SET seen = ?2 WHERE id = ?1').bind(open.id, at).run();
  else {
    await env.DB.prepare('INSERT INTO visits (visitor_id, started, seen) VALUES (?1, ?2, ?2)').bind(visitor.id, at).run();
    tell(env, `🌐 Новий вхід на сайт: ${who}${newcomer ? ' · новий відвідувач' : ''}`);
  }

  // Місце приймається лише від пристрою, на якому людина дала згоду.
  const point = device && cleanPoint(body.point, ref);
  if (!point) return;
  const recent = await env.DB.prepare('SELECT 1 AS yes FROM points WHERE visitor_id = ?1 AND at > ?2 LIMIT 1').bind(visitor.id, at - POINT_PAUSE).first();
  if (recent || !(await room())) return;
  // Перша точка цього візиту: повідомляємо, де людина користується сайтом. Далі в Telegram не йдемо, щоб не стежити за маршрутом.
  const earlier = await env.DB.prepare('SELECT 1 AS yes FROM points WHERE visitor_id = ?1 AND at >= ?2 LIMIT 1').bind(visitor.id, started).first();
  await env.DB.prepare('INSERT INTO points (visitor_id, at, lat, lon, ref, km, accuracy, mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(visitor.id, at, point.lat, point.lon, point.ref, point.km, point.accuracy, point.mode).run();
  if (earlier) return;
  const road = point.ref ? `${point.ref}${point.km === null ? '' : `, км ${point.km}`}` : 'поза трасою';
  // П'ять знаків після коми це близько метра: більше GPS однаково не дає.
  const [lat, lon] = [point.lat, point.lon].map((value) => value.toFixed(5).replace(/0+$/, '').replace(/\.$/, ''));
  tell(env, `📍 Координати відвідувача (${who}): ${road}${point.accuracy === null ? '' : ` · точність ${point.accuracy} м`}\n${MODE_TEXT[point.mode]}\n${lat}, ${lon}\nhttps://www.google.com/maps?q=${lat},${lon}`);
}

// where: частина запиту до visitors, value: її значення ?1.
async function remove(env, where, value) {
  for (const table of ['points', 'visits']) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE visitor_id IN (SELECT id FROM visitors WHERE ${where})`).bind(value).run();
  }
  await env.DB.prepare(`DELETE FROM visitors WHERE ${where}`).bind(value).run();
}

// Людина забрала згоду: прибираємо все, що записано з цього пристрою.
export async function forgetDevice(env, device) {
  if (typeof device !== 'string' || !DEVICE.test(device)) return;
  await remove(env, 'key LIKE ?1', `d:${await hash(`${env.SALT}:${device}`)}:%`);
}

export const forgetUser = (env, userId) => remove(env, 'user_id = ?1', userId);
export const forgetVisitor = (env, id) => remove(env, 'id = ?1', id);

export async function purge(env, at = seconds()) {
  const old = at - KEEP_DAYS * DAY;
  await env.DB.prepare('DELETE FROM points WHERE at < ?1').bind(old).run();
  await env.DB.prepare('DELETE FROM visits WHERE seen < ?1').bind(old).run();
  await env.DB.prepare('DELETE FROM visitors WHERE last < ?1').bind(old).run();
  // Ключ гостя без згоди виведений з адреси й потрібен лише в ту саму добу: далі його стираємо.
  await env.DB.prepare("UPDATE visitors SET key = 'x:' || id WHERE key LIKE 'a:%' AND first < ?1").bind(at - (at % DAY)).run();
  await env.DB.prepare('DELETE FROM hits WHERE key < ?1').bind(new Date(at * 1000).toISOString().slice(0, 10)).run();
}

const kyiv = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
const dayOf = (at) => kyiv.format(new Date(at * 1000));

// Зведення за 30 днів. Один обліковий запис на двох пристроях рахується як один відвідувач.
export async function stats(env, at = seconds()) {
  const days = [];
  // Полудень, щоб перехід на літній час не пропустив і не подвоїв день.
  const noon = Date.parse(`${dayOf(at)}T12:00:00Z`) / 1000;
  for (let back = 29; back >= 0; back -= 1) days.push(dayOf(noon - back * DAY));
  const { results } = await env.DB.prepare(
    'SELECT v.visitor_id, v.seen, p.user_id, p.device, p.country FROM visits v JOIN visitors p ON p.id = v.visitor_id WHERE v.seen > ?1',
  ).bind(at - 31 * DAY).all();
  const rows = results
    .map((row) => ({ ...row, day: dayOf(row.seen), who: row.user_id ? `u${row.user_id}` : `g${row.visitor_id}` }))
    .filter((row) => row.day >= days[0]);

  const period = (from) => {
    const inside = rows.filter((row) => row.day >= from);
    const users = new Set(inside.filter((row) => row.user_id).map((row) => row.who)).size;
    const all = new Set(inside.map((row) => row.who)).size;
    return { visitors: all, users, guests: all - users, visits: inside.length };
  };
  const split = (field) => {
    const seen = new Map();
    for (const row of rows) seen.set(row.who, row[field]);
    const count = new Map();
    for (const value of seen.values()) count.set(value, (count.get(value) ?? 0) + 1);
    return [...count].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  };

  const { results: roads } = await env.DB.prepare(
    'SELECT ref, count(DISTINCT visitor_id) AS visitors, count(*) AS points FROM points WHERE at > ?1 AND ref IS NOT NULL GROUP BY ref ORDER BY visitors DESC, points DESC LIMIT 10',
  ).bind(at - 30 * DAY).all();
  const counts = await env.DB.prepare(`SELECT
    (SELECT count(*) FROM posts WHERE status = 'pending') AS pending,
    (SELECT count(*) FROM posts WHERE status = 'approved') AS approved,
    (SELECT count(*) FROM reports) AS reports,
    (SELECT count(*) FROM fuel WHERE status = 'pending') AS fuel,
    (SELECT count(*) FROM signs WHERE status = 'pending') AS signs,
    (SELECT count(*) FROM feedback) AS feedback,
    (SELECT count(*) FROM users) AS users,
    (SELECT count(*) FROM errors WHERE last > ?1) AS errors`).bind(at - DAY).first();

  return {
    today: period(days[29]),
    week: period(days[23]),
    month: period(days[0]),
    days: days.map((day) => {
      const who = (signed) => new Set(rows.filter((row) => row.day === day && !row.user_id !== signed).map((row) => row.who)).size;
      return { day, users: who(true), guests: who(false) };
    }),
    devices: split('device'),
    countries: split('country'),
    roads,
    counts,
  };
}

export async function listVisitors(env) {
  const { results } = await env.DB.prepare(`SELECT p.id, u.email, p.device, p.browser, p.country, p.app, p.first, p.last,
    substr(p.key, 1, 2) = 'd:' AS consent,
    (SELECT count(*) FROM visits v WHERE v.visitor_id = p.id) AS visits,
    (SELECT count(*) FROM points c WHERE c.visitor_id = p.id) AS points,
    l.ref, l.km, l.lat, l.lon, l.at
    FROM visitors p LEFT JOIN users u ON u.id = p.user_id
    LEFT JOIN points l ON l.id = (SELECT max(id) FROM points WHERE visitor_id = p.id)
    ORDER BY p.last DESC LIMIT 500`).all();
  return results;
}

export async function visitorHistory(env, id) {
  const { results: visits } = await env.DB.prepare('SELECT started, seen FROM visits WHERE visitor_id = ?1 ORDER BY seen DESC LIMIT 100').bind(id).all();
  const { results: points } = await env.DB.prepare('SELECT at, lat, lon, ref, km, accuracy, mode FROM points WHERE visitor_id = ?1 ORDER BY id DESC LIMIT 500').bind(id).all();
  return { visits, points };
}
