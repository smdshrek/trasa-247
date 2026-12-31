// Дорожні знаки: вибір із каталогу, підказана назва пункту й показ схваленого знака на карті.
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

test('знак початку населеного пункту: назва підставляється, її можна виправити', async () => {
  const sent = [];
  const { places } = JSON.parse(await readFile(new URL('../../data/settlements.json', import.meta.url), 'utf8'));
  const [latitude, longitude, village] = places.find((p) => p[3] === 1);
  const approved = { code: '5.49', lat: latitude, lon: longitude, name: village };
  const api = async (route) => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': '*' };
    if (new URL(request.url()).pathname !== '/signs') return route.abort();
    if (request.method() === 'GET') return route.fulfill({ headers, json: { signs: [approved] } });
    sent.push(JSON.parse(request.postData()));
    return route.fulfill({ headers, json: { ok: true } });
  };
  const { page, context, errors } = await openPage(browser, site.url, { api, geolocation: { latitude, longitude, accuracy: 5 } });
  await page.click('#more-open');
  await page.click('#sign-add');
  await page.waitForSelector('#sign-grid button');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-catalog.png` });
  await page.click('#sign-grid button[title^="5.49 "]');
  assert.equal(await page.isDisabled('#sign-save'), true);
  await page.click('#sign-here');
  await page.waitForFunction((name) => document.getElementById('sign-name').value === name, village);
  await page.waitForSelector('.road-sign img');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-form.png` });
  await page.fill('#sign-name', 'Виправлена');
  await page.click('#sign-save');
  await page.waitForSelector('#sign-form', { state: 'hidden' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, '5.49');
  assert.equal(sent[0].name, 'Виправлена');
  assert.deepEqual(errors, []);
  await context.close();
});
