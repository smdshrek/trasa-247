// Загальне для браузерних тестів: статичний сервер сайту й справжній браузер без зовнішньої мережі.
// Потрібен встановлений Chrome чи Edge (на GitHub Actions Chrome є); змінна E2E_CHANNEL вибирає один із них.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
// Прозорий піксель замість плиток OpenStreetMap: тести не ходять в інтернет.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// Ті самі захисні заголовки, що віддає живий сервер: політика CSP береться з server/web.Caddyfile,
// тож будь-яке порушення (вбудований стиль чи скрипт) падає в тестах, а не в користувача.
const csp = (await readFile(join(root, 'server/web.Caddyfile'), 'utf8')).match(/Content-Security-Policy "([^"]+)"/)[1];

export async function startSite() {
  const server = createServer(async (request, response) => {
    let path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    if (path.endsWith('\\') || path.endsWith('/')) path += 'index.html';
    try {
      const body = await readFile(join(root, path));
      response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'content-security-policy': csp });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((done) => server.close(done)) };
}

export async function startBrowser() {
  const channels = process.env.E2E_CHANNEL ? [process.env.E2E_CHANNEL] : ['chrome', 'msedge'];
  let lastError;
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel });
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Не вдалося запустити Chrome чи Edge: ${lastError?.message}`);
}

// Нова сторінка зі збереженим місцем та без зовнішніх запитів.
// api: обробник запитів до сервера спільної бази (route Playwright); без нього вони обриваються, як без зв'язку.
// locale: мова браузера (navigator.languages), від неї залежить мова застосунку.
export async function openPage(browser, url, { geolocation, permissions = [], serviceWorkers = 'block', api = (route) => route.abort(), locale = 'uk-UA' } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    locale,
    serviceWorkers,
    ...(geolocation ? { geolocation } : {}),
    permissions: [...(geolocation ? ['geolocation'] : []), ...permissions],
  });
  await context.route(/tile\.openstreetmap\.org/, (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
  await context.route(/api\.trasa247\.online/, api);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text())) errors.push(message.text());
  });
  await page.goto(url);
  return { page, context, errors };
}
