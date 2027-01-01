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
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForSelector('.road-plate .town-plate');
  assert.equal(await page.$eval('.road-plate .town-plate', (p) => getComputedStyle(p).backgroundColor), 'rgb(255, 255, 255)', 'біла і в темній темі');
  assert.equal(await page.textContent('.road-plate .town-plate'), village, 'на табличці назва пункту, а не зразок');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-form.png` });
  assert.equal(await page.isDisabled('#sign-save'), true, 'без напрямку не надсилається');
  await page.selectOption('#sign-course', '90');
  await page.fill('#sign-name', 'Виправлена');
  assert.equal(await page.textContent('#sign-chosen .town-plate'), 'Виправлена');
  await page.click('#sign-save');
  await page.waitForSelector('#sign-form', { state: 'hidden' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, '5.49');
  assert.equal(sent[0].name, 'Виправлена');
  assert.equal(sent[0].course, 90);
  assert.deepEqual(errors, []);
  await context.close();
});

test('під час водіння застосунок попереджає про знак водія у своєму напрямку', async () => {
  const lat = 49.5;
  const lon = 31.5;
  const sign = { code: '3.29-050', lat, lon, name: '', course: 0 };
  const api = async (route) => {
    if (new URL(route.request().url()).pathname !== '/signs') return route.abort();
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { signs: [sign] } });
  };
  const before = (metres) => ({ latitude: lat - metres / 111195, longitude: lon, accuracy: 5 });
  const { page, context, errors } = await openPage(browser, site.url, { api, geolocation: before(450) });
  await page.click('#drive');
  for (const metres of [400, 360, 320, 280, 240]) {
    await page.waitForTimeout(1100);
    await context.setGeolocation(before(metres));
  }
  const alert = page.locator('#drive-alert');
  await alert.waitFor();
  assert.match(await alert.textContent(), /Обмеження максимальної швидкості \(50\) · \d+ м/);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-drive.png` });
  for (const metres of [50, -60]) {
    await page.waitForTimeout(1100);
    await context.setGeolocation(before(metres));
  }
  await alert.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await context.close();
});

test('з режиму водіння одним дотиком додаються камера й заправка, а знак із каталогу', async () => {
  const sent = [];
  const api = async (route) => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': '*' };
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && ['/signs', '/fuel'].includes(pathname)) {
      sent.push([pathname, JSON.parse(request.postData())]);
      return route.fulfill({ headers, json: { ok: true } });
    }
    return route.abort();
  };
  const geolocation = { latitude: 49.5, longitude: 31.5, accuracy: 5 };
  const { page, context, errors } = await openPage(browser, site.url, { api, geolocation });
  await page.click('#drive');
  const note = page.locator('#drive-note');
  await page.waitForFunction(() => document.getElementById('drive-status').textContent.length > 0 && !document.getElementById('drive-status').textContent.includes('GPS…'));
  for (const button of ['#drive-add-cam', '#drive-add-fuel']) {
    await context.setGeolocation({ ...geolocation, latitude: geolocation.latitude + sent.length / 100000 });
    await page.waitForTimeout(500);
    await page.click('#drive-add');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-add.png` });
    await page.click(button);
    await note.filter({ hasText: 'Дякуємо' }).waitFor();
  }
  await context.setGeolocation({ ...geolocation, latitude: geolocation.latitude + 0.00003 });
  await page.waitForTimeout(500);
  await page.click('#drive-add');
  await page.click('#drive-add-sign');
  await page.click('#sign-grid button[title^="5.49 "]');
  await page.fill('#drive-add-name', 'Тестове');
  await page.click('#drive-add-name-row button');
  await page.waitForSelector('#drive-add-card', { state: 'hidden' });
  await note.filter({ hasText: 'знак' }).waitFor();
  assert.deepEqual(sent.map(([path, body]) => [path, body.code, body.name]), [['/signs', '5.76', ''], ['/fuel', undefined, ''], ['/signs', '5.49', 'Тестове']]);
  assert.deepEqual(errors, []);
  await context.close();
});

test('вимкнений у меню вид знаків за кермом мовчить, увімкнений назад попереджає', async () => {
  const lat = 49.5;
  const lon = 31.5;
  const api = async (route) => {
    if (new URL(route.request().url()).pathname !== '/signs') return route.abort();
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { signs: [{ code: '5.49', lat, lon, name: 'Проба', course: 0 }] } });
  };
  const before = (metres) => ({ latitude: lat - metres / 111195, longitude: lon, accuracy: 5 });
  for (const muted of [true, false]) {
    const { page, context, errors } = await openPage(browser, site.url, { api, geolocation: before(450) });

    await page.evaluate((off) => {
      const box = document.querySelector('#warn-list input[value="town"]');
      if (box.checked === off) box.click();
      document.getElementById('more').close();
    }, muted);
    await page.click('#drive');
    for (const metres of [400, 360, 320, 280, 240]) {
      await page.waitForTimeout(1100);
      await context.setGeolocation(before(metres));
    }
    assert.equal(await page.isVisible('#drive-alert'), !muted);
    if (!muted) assert.match(await page.textContent('#drive-alert'), /Проба/);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('парні знаки в одному місці: з кожного боку оголошується свій', async () => {
  const lat = 49.5;
  const lon = 31.5;
  const town = { lat, lon, name: 'Проба' };
  const signs = [{ ...town, code: '5.49', course: 0 }, { ...town, code: '5.50', course: 180 }];
  const api = async (route) => {
    if (new URL(route.request().url()).pathname !== '/signs') return route.abort();
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { signs } });
  };
  // side: -1 їдемо на північ із півдня, 1 їдемо на південь із півночі.
  for (const [side, said, silent] of [[-1, /Початок населеного пункту Проба/, /Кінець/], [1, /Кінець населеного пункту Проба/, /Початок/]]) {
    const at = (metres) => ({ latitude: lat + (side * metres) / 111195, longitude: lon, accuracy: 5 });
    const { page, context, errors } = await openPage(browser, site.url, { api, geolocation: at(450) });
    await page.click('#drive');
    for (const metres of [400, 360, 320, 280, 240]) {
      await page.waitForTimeout(1100);
      await context.setGeolocation(at(metres));
    }
    const alert = page.locator('#drive-alert');
    await alert.waitFor();
    assert.match(await alert.textContent(), said);
    assert.doesNotMatch(await alert.textContent(), silent);
    assert.deepEqual(errors, []);
    await context.close();
  }
});
