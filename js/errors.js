// Збір помилок скриптів: власник дізнається, що в когось щось зламалося, і виправляє, поки не написали.
// Надсилається лише текст помилки, файл і рядок нашого скрипта та версія застосунку. Без місця, без адреси сторінки
// з параметрами, без пошуку чи записів людини; сервер додає тільки вид пристрою (server/errors.js).
import { SHARED_API } from './config.js';

const MAX_PER_PAGE = 5; // з однієї відкритої сторінки; повторюваний цикл помилок не має засипати сервер
const BUILD = /^trasa247-[0-9a-f]{10}$/;

// Версія застосунку на пристрої: назва кешу service worker. Допомагає відрізнити стару копію від свіжої.
async function build() {
  try {
    return (await globalThis.caches.keys()).find((name) => BUILD.test(name)) ?? '';
  } catch {
    return '';
  }
}

// Адреси лишаємо без домену, параметрів і решітки, прибираємо пошту й координати: у звіт нічого з цього не йде.
const redact = (text) => String(text ?? '')
  .replace(/https?:\/\/[^\s)'"]+/g, (url) => {
    try {
      return new URL(url).pathname;
    } catch {
      return '[url]';
    }
  })
  .replace(/[^\s@,;()]+@[^\s@,;()]+\.[^\s@,;()]+/g, '[email]')
  .replace(/-?\d{1,3}\.\d{4,}/g, '#');

const seen = new Set();

// Повертає true, якщо помилку надіслано. send замінюють у тестах.
export async function report(kind, { message, source = '', line = 0, col = 0, stack = '' }, send = post) {
  if (!SHARED_API || seen.size >= MAX_PER_PAGE) return false;
  const text = redact(message).slice(0, 300);
  const id = `${text}|${source}|${line}`;
  if (!text || seen.has(id)) return false;
  seen.add(id);
  return send({ kind, message: text, source: redact(source).slice(0, 200), line, col, stack: redact(stack).slice(0, 800), build: await build() });
}

async function post(body) {
  if (globalThis.navigator?.onLine === false) return false;
  try {
    // Без власних заголовків, щоб браузер не робив додаткового запиту перед відправкою; keepalive доставить і під час закриття.
    const response = await fetch(`${SHARED_API}/error`, { method: 'POST', body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}

// target: window або його замінник у тестах.
export function initErrors(target = globalThis, send = post) {
  target.addEventListener?.('error', (event) => {
    // Помилки завантаження картинок і скриптів не мають message: це не наші збої в коді.
    if (!event.message) return;
    report('error', { message: event.message, source: event.filename, line: event.lineno, col: event.colno, stack: event.error?.stack }, send);
  });
  target.addEventListener?.('unhandledrejection', (event) => {
    const reason = event.reason;
    report('promise', { message: reason?.message ?? String(reason), stack: reason?.stack }, send);
  });
}
