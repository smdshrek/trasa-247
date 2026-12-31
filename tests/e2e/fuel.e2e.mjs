// Заправки: позначки на карті й додавання нової. Сервер спільної бази підмінений.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openPage, startBrowser, startSite } from './harness.mjs';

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

test('заправки видно зблизька, а нову можна додати дотиком по карті', async () => {
  const sent = [];
  const api = async (route) => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': '*' };
    if (!new URL(request.url()).pathname.startsWith('/fuel')) return route.abort();
    if (request.method() === 'GET') return route.fulfill({ headers, json: { stations: [] } });
    sent.push(JSON.parse(request.postData()));
    return route.fulfill({ headers, json: { ok: true } });
  };
  const stations = JSON.parse(await readFile(new URL('../../data/fuel.json', import.meta.url), 'utf8')).stations;
  assert.ok(stations.length > 1000);
  const { page, context, errors } = await openPage(browser, site.url, { api });
  await page.click('#more-open');
  await page.click('#fuel-add');
  assert.equal(await page.isDisabled('#fuel-save'), true);
  const box = await page.locator('#map').boundingBox();
  // Здалеку перший дотик лише наближає, другий вибирає місце.
  await page.mouse.click(box.width / 2, 150);
  await page.waitForTimeout(800);
  await page.mouse.click(box.width / 2, 200);
  await page.waitForSelector('#fuel-save:not([disabled])');
  await page.fill('#fuel-name', 'Тестова');
  await page.click('#fuel-save');
  await page.waitForSelector('#fuel-form', { state: 'hidden' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, 'Тестова');
  assert.ok(Math.abs(sent[0].lat - 49) < 5 && Number.isFinite(sent[0].lon));
  assert.deepEqual(errors, []);
  await context.close();
});

test('там, де заправка вже є, вона на карті, а друга не надсилається', async () => {
  const sent = [];
  const api = async (route) => {
    if (route.request().method() === 'POST' && new URL(route.request().url()).pathname === '/fuel') sent.push(1);
    return route.abort();
  };
  const [latitude, longitude] = JSON.parse(await readFile(new URL('../../data/fuel.json', import.meta.url), 'utf8')).stations[100];
  const { page, context, errors } = await openPage(browser, site.url, { api, geolocation: { latitude, longitude, accuracy: 5 } });
  await page.click('#more-open');
  await page.click('#fuel-add');
  await page.click('#fuel-here');
  await page.waitForSelector('.leaflet-fuel-pane .sign-fuel', { state: 'attached' });
  await page.waitForSelector('#fuel-save:not([disabled])');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.click('#fuel-save');
  await page.waitForSelector('#fuel-form', { state: 'hidden' });
  assert.match(await page.textContent('#result-title'), /вже є/);
  assert.equal(sent.length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});
