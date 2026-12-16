// Помилки у браузері користувачів: що зламалося в скриптах застосунку, а не хто це побачив.
// Зберігаємо лише текст помилки, файл і рядок нашого скрипта, версію застосунку та вид пристрою.
// IP-адреси, місця, адреса сторінки з параметрами й повний User-Agent не зберігаються.
// Однакові помилки зливаються в один запис із лічильником. Усе старше за KEEP_DAYS видаляється.
import { describe, details } from './visits.js';

export const KEEP_DAYS = 30;
export const MAX_KINDS = 500; // різних помилок разом: більше не пишемо, щоб базу не можна було засипати
export const REPORTS_PER_DAY = 1000; // повідомлень від усіх разом за добу
const REPEATS = [10, 100, 1000]; // на яких повтореннях нагадуємо в Telegram
const BOTS = /bot|crawl|spider|slurp|headless|lighthouse/i;
const BUILD = /^trasa247-[0-9a-f]{10}$/;
const OURS = /^\/?(?:js|vendor)\/[\w./-]+\.js$|^\/?(?:sw|index)\.(?:js|html)$/;
const NOISE = /ResizeObserver loop|^Script error\.?$|Non-Error promise rejection|Load failed$|Failed to fetch$|NetworkError|The operation was aborted|AbortError/i;
const DAY = 86400;

const seconds = () => Math.floor(Date.now() / 1000);
const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);

// Адреса в тексті помилки лишаємо без домену, параметрів і решітки: там бувають траса, кілометр чи пошуковий запит.
const redact = (text) => String(text ?? '')
  .replace(/https?:\/\/[^\s)'"]+/g, (url) => {
    try {
      return new URL(url).pathname;
    } catch {
      return '[адреса]';
    }
  })
  .replace(/[^\s@,;()]+@[^\s@,;()]+\.[^\s@,;()]+/g, '[пошта]')
  .replace(/-?\d{1,3}\.\d{4,}/g, '#'); // координати

const int = (value) => (Number.isInteger(value) && value >= 0 && value <= 1e6 ? value : 0);

// Приводить тіло запиту до безпечного вигляду. null: помилку не записуємо (шум, чужий скрипт, розширення браузера).
export function clean(body) {
  if (!body || typeof body !== 'object') return null;
  const message = redact(typeof body.message === 'string' ? body.message : '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!message || NOISE.test(message)) return null;
  let source = '';
  try {
    source = new URL(String(body.source ?? ''), 'https://x.invalid').pathname;
  } catch {
    // адреси немає
  }
  const stack = redact(typeof body.stack === 'string' ? body.stack : '').split('\n').slice(0, 8).map((line) => line.trim().slice(0, 160)).join('\n').slice(0, 800);
  // Помилки з розширень браузера й чужих скриптів нам не цікаві: у стеку мають бути наші файли.
  if (!OURS.test(source) && !/(?:^|\s|@|\()\/?(?:js|vendor)\/[\w./-]+\.js/.test(stack)) return null;
  return {
    message,
    source: OURS.test(source) ? source.replace(/^\//, '') : '',
    line: int(body.line),
    col: int(body.col),
    stack,
    kind: body.kind === 'promise' ? 'promise' : 'error',
    build: typeof body.build === 'string' && BUILD.test(body.build) ? body.build : '',
  };
}

function tell(env, text, options) {
  try {
    env.notify?.(text, options);
  } catch {
    // сповіщення не головне
  }
}

const place = (item) => `${item.source || 'скрипт'}${item.line ? `:${item.line}` : ''}`;

// Записує помилку. Повертає true, якщо вона нова або повторилася на круглому числі й про це сповіщено.
export async function record(env, body, { agent = '', language = '' }, at = seconds()) {
  if (BOTS.test(agent)) return false;
  const item = clean(body);
  if (!item) return false;
  const fp = await hash(`${item.message}|${item.source}|${item.line}|${item.col}`);
  const about = describe(agent);
  const more = details(agent, language);
  const where = `${more.system || about.device} · ${about.browser}${more.browserVersion ? ` ${more.browserVersion}` : ''}`;

  const known = await env.DB.prepare('SELECT 1 AS yes FROM errors WHERE fp = ?1').bind(fp).first();
  if (!known) {
    const { n } = await env.DB.prepare('SELECT count(*) AS n FROM errors').first();
    if (n >= MAX_KINDS) return false;
  }
  const row = await env.DB.prepare(
    `INSERT INTO errors (fp, message, source, line, col, stack, kind, build, device, first, last, n)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1)
     ON CONFLICT(fp) DO UPDATE SET n = n + 1, last = ?10, build = ?8, device = ?9 RETURNING n`,
  ).bind(fp, item.message, item.source, item.line, item.col, item.stack, item.kind, item.build, where, at).first();

  if (row.n === 1) {
    tell(env, `🐞 Нова помилка в застосунку\n${item.message}\n${place(item)} · ${where}${item.build ? ` · ${item.build.slice(-6)}` : ''}`, { admin: true, key: `error:${fp}`, every: DAY * 1000 });
    return true;
  }
  if (REPEATS.includes(row.n)) {
    tell(env, `🐞 Помилка повторюється: вже ${row.n} разів\n${item.message}\n${place(item)}`, { admin: true, key: `error:${fp}:${row.n}`, every: DAY * 1000 });
    return true;
  }
  return false;
}

export async function listErrors(env) {
  const { results } = await env.DB.prepare('SELECT id, message, source, line, col, stack, kind, build, device, first, last, n FROM errors ORDER BY last DESC LIMIT 200').all();
  return results;
}

export const forgetError = (env, id) => env.DB.prepare('DELETE FROM errors WHERE id = ?1').bind(id).run();

export const purgeErrors = (env, at = seconds()) => env.DB.prepare('DELETE FROM errors WHERE last < ?1').bind(at - KEEP_DAYS * DAY).run();

// Скільки різних помилок траплялося за останню добу: для значка в адмінці й зведення.
export async function recentErrors(env, at = seconds()) {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM errors WHERE last > ?1').bind(at - DAY).first();
  return row?.n ?? 0;
}
