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
