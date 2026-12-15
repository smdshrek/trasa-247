// Браузерні тести справжнього застосунку: node --test tests/e2e (npm run test:e2e).
// Не входять у звичайний `node --test`, бо потребують Chrome чи Edge.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startSite, startBrowser, openPage } from './harness.mjs';

let site;
let browser;
before(async () => {
  site = await startSite();
  browser = await startBrowser();
});
after(async () => {
  await browser?.close();
  await site?.close();
});

// Відомий стовпчик М-03, 26 км з data/posts.json.
const POST = { latitude: 50.385618, longitude: 30.7937336, accuracy: 10 };
const result = (page) => page.locator('#result');

async function search(page, road, km) {
  await page.fill('#road', road);
  await page.fill('#km', km);
  await page.press('#km', 'Enter');
}

test('сторінка відкривається без помилок, карта й панель на місці', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await page.locator('.leaflet-container').waitFor();
  assert.equal(await page.locator('#locate').isVisible(), true);
  assert.equal(await page.locator('#drive-view').isHidden(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('пошук за трасою й кілометром називає стовпчик', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await search(page, 'М-03', '26');
  await result(page).filter({ hasText: 'Траса М-03, 26 км' }).waitFor();
  assert.match(await result(page).innerText(), /За стовпчиком з OpenStreetMap/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('пошук підказує траси під час набору', async () => {
  const { page, context } = await openPage(browser, site.url);
  await page.fill('#road', 'М-0');
  await page.locator('#road-list li').first().waitFor();
  assert.ok(await page.locator('#road-list li').count() > 1);
  await context.close();
});

test('посилання на кілометр відкриває той самий кілометр', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}#M-03/26`);
  await result(page).filter({ hasText: 'Траса М-03, 26 км' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('«Де я зараз?» знаходить стовпчик за геолокацією', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST });
  await page.click('#locate');
  await result(page).filter({ hasText: 'Траса М-03' }).waitFor();
  assert.match(await result(page).innerText(), /Найближчий відомий стовпчик: 26 км/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('режим водіння відкривається з потрібною трасою і закривається', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST });
  await page.click('#locate');
  await result(page).filter({ hasText: 'Траса М-03' }).waitFor();
  await page.click('#drive');
  const view = page.locator('#drive-view');
  await view.waitFor();
  assert.match(await view.innerText(), /М-03/);
  assert.match(await view.innerText(), /Записати стовпчик/);
  await view.getByRole('button', { name: 'Вийти' }).click();
  await view.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await context.close();
});

test('без інтернету застосунок відкривається зі збереженої копії й шукає кілометр', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { serviceWorkers: 'allow' });
  // Чекаємо, доки воркер збере оболонку й дані доріг.
  await page.waitForFunction(async () => {
    const ready = await navigator.serviceWorker?.ready;
    if (!ready?.active) return false;
    const shell = (await caches.keys()).find((name) => name.startsWith('trasa247-'));
    const data = await caches.open('trasa247data').then((cache) => cache.keys());
    return Boolean(shell) && data.length >= 4;
  }, null, { timeout: 60000 });
  await context.setOffline(true);
  await page.reload();
  await search(page, 'М-03', '26');
  await result(page).filter({ hasText: 'Траса М-03, 26 км' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('бібліотеки офлайн-карти вантажаться лише на вимогу', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await page.locator('.leaflet-container').waitFor();
  assert.equal(await page.evaluate(() => typeof window.protomapsL), 'undefined', 'до потреби їх немає');
  const kind = await page.evaluate(async () => {
    const { mapLayer } = await import('./js/offline-map.js');
    const layer = await mapLayer(new Blob(['x']));
    return `${typeof window.pmtiles}/${typeof window.protomapsL}/${typeof layer.addTo}`;
  });
  assert.equal(kind, 'object/object/function');
  assert.deepEqual(errors, []);
  await context.close();
});

test('сторінка політики приватності має оформлення попри суворі правила CSP', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}privacy.html`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).maxWidth), '640px');
  assert.deepEqual(errors, []);
  await context.close();
});
