// Камери й переїзди: позначки зблизька й перемикач у меню.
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

test('камери й переїзди видно зблизька, а перемикач їх прибирає', async () => {
  const { objects } = JSON.parse(await readFile(new URL('../../data/objects.json', import.meta.url), 'utf8'));
  for (const type of ['cam', 'rail']) {
    const { lat, lon } = objects.find((o) => o.t === type);
    const { page, context, errors } = await openPage(browser, site.url);
    await page.evaluate(([a, b]) => localStorage.setItem('trasa247:view', JSON.stringify({ ref: 'немає', lat: a, lng: b, zoom: 15 })), [lat, lon]);
    await page.reload();
    await page.waitForSelector(`.sign-${type}`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${type}.png` });
    await page.click('#more-open');
    await page.uncheck('#objects-show');
    await page.waitForSelector('.sign', { state: 'detached' });
    await page.reload();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.sign').count(), 0, 'вибір пам’ятається');
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('під час водіння плашка з’являється перед камерою й зникає після неї', async () => {
  const { objects } = JSON.parse(await readFile(new URL('../../data/objects.json', import.meta.url), 'utf8'));
  const camera = objects.find((o) => o.t === 'cam' && o.v && o.r.length === 1 && o.b.length === 1);
  const course = (camera.b[0] * Math.PI) / 180;
  // Місце за metres метрів до камери на її курсі.
  const before = (metres) => ({
    latitude: camera.lat - (metres * Math.cos(course)) / 111195,
    longitude: camera.lon - (metres * Math.sin(course)) / (111195 * Math.cos((camera.lat * Math.PI) / 180)),
    accuracy: 5,
  });
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: before(520) });
  await page.click('#drive');
  // Браузер не дає курсу й швидкості: застосунок рахує їх із переміщення.
  for (const metres of [480, 450, 420, 390, 360]) {
    await page.waitForTimeout(1100);
    await context.setGeolocation(before(metres));
  }
  const alert = page.locator('#drive-alert');
  await alert.waitFor();
  assert.match(await alert.textContent(), new RegExp(`Камера · \\d+ м · обмеження ${camera.v}`));
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-drive.png` });
  for (const metres of [60, -60]) {
    await page.waitForTimeout(1100);
    await context.setGeolocation(before(metres));
  }
  await alert.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await context.close();
});
