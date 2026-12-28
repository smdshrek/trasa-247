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

test('пошук за назвою міста показує його на карті, а траси, що починаються з нього, йдуть першими', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await page.fill('#road', 'Львів');
  await page.locator('#road-list li').first().waitFor();
  const items = await page.locator('#road-list li').allInnerTexts();
  assert.match(items[0], /Львів\s+населений пункт/);
  assert.match(items[1], /М-10/);
  await page.locator('#road-list li').first().click();
  await result(page).filter({ hasText: 'Львів' }).waitFor();
  assert.equal(await page.inputValue('#road'), 'Львів');
  assert.deepEqual(errors, []);
  await context.close();
});

// Сервер адрес: відповідає на /suggest (підказки під час набору), /geocode (Enter) і /reverse, решту віддає порожньою.
function addressServer(place = { title: 'вулиця Шевченка, 5', detail: 'Бориспіль', lat: 50.385, lon: 30.79, kind: 'house', zoom: 18 }) {
  const asked = [];
  const cors = { 'access-control-allow-origin': '*' };
  const json = (route, data, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(data) });
  const handler = (route) => {
    const url = new URL(route.request().url());
    asked.push(url.pathname + url.search);
    if (url.pathname === '/geocode' || url.pathname === '/suggest') {
      return json(route, { results: [{ title: 'вулиця Хрещатик, 22', detail: 'Київ', lat: 50.4474, lon: 30.5221, kind: 'house', zoom: 18 }] });
    }
    if (url.pathname === '/reverse') return json(route, { place });
    if (url.pathname === '/posts') return json(route, { posts: [] });
    if (url.pathname === '/config') return json(route, {});
    return json(route, {}, 404);
  };
  return { asked, handler };
}

test('адресу (вулиця, будинок) шукає сервер: список з’являється після паузи в наборі, вибір показує будинок на карті', async () => {
  const server = addressServer();
  const { page, context, errors } = await openPage(browser, site.url, { api: server.handler });
  await page.fill('#road', 'Київ, Хрещатик 22');
  await page.locator('#road-list li', { hasText: 'вулиця Хрещатик, 22' }).waitFor();
  // Під час набору йдуть підказки (доповнюють останнє слово), а не точний пошук.
  assert.ok(!server.asked.some((q) => q.startsWith('/geocode')));
  const geocoded = server.asked.filter((q) => q.startsWith('/suggest'));
  assert.equal(geocoded.length, 1);
  const query = new URL(geocoded[0], 'http://x').searchParams;
  assert.equal(query.get('q'), 'Київ, Хрещатик 22');
  assert.match(query.get('lat'), /^\d+\.\d$/);
  await page.locator('#road-list li', { hasText: 'вулиця Хрещатик, 22' }).click();
  await result(page).filter({ hasText: 'вулиця Хрещатик, 22' }).waitFor();
  assert.match(await result(page).innerText(), /Київ/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('Enter у полі з адресою веде на найкращий збіг, а без відповіді сервера лишається звичайне повідомлення', async () => {
  const server = addressServer();
  const first = await openPage(browser, site.url, { api: server.handler });
  await first.page.fill('#road', 'Хрещатик 22 Київ');
  await first.page.press('#road', 'Enter');
  await result(first.page).filter({ hasText: 'вулиця Хрещатик, 22' }).waitFor();
  assert.ok(server.asked.some((q) => q.startsWith('/geocode')));
  await first.context.close();
  // Сервер недосяжний: нічого не знайдено, але застосунок пояснює, що робити.
  const second = await openPage(browser, site.url);
  await second.page.fill('#road', 'Хрещатик 22 Київ');
  await second.page.press('#road', 'Enter');
  await result(second.page).filter({ hasText: 'Адреси зараз не знайти' }).waitFor();
  await second.context.close();
});

test('після «Де я зараз?» під відповіддю з’являється адреса місця', async () => {
  const server = addressServer();
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await page.click('#locate');
  await result(page).filter({ hasText: 'Місце: вулиця Шевченка, 5, Бориспіль' }).waitFor();
  assert.ok(server.asked.some((q) => q.startsWith('/reverse?')));
  assert.deepEqual(errors, []);
  await context.close();
});

test('на дорозі адреса називає найближчий будинок і відстань до нього', async () => {
  const place = { title: 'Наукова вулиця, 5', detail: 'Львів', lat: 49.8, lon: 24, kind: 'house', zoom: 18, nearest: { title: 'Наукова вулиця, 5', meters: 52 } };
  const server = addressServer(place);
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await page.click('#locate');
  await result(page).filter({ hasText: 'Місце: Наукова вулиця, 5, Львів (найближчий будинок, приблизно 50 м)' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('згода ділитися місцем питається не одразу, а після першого запиту місця', async () => {
  const server = fakeServer();
  const { page, context } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await page.waitForFunction(() => !document.getElementById('track-row').hidden); // запуск згоди завершився
  assert.equal(await page.locator('#consent').isHidden(), true);
  await page.click('#locate');
  await page.locator('#consent').waitFor();
  await page.click('#consent-no');
  assert.equal(await page.locator('#consent').isHidden(), true);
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
  // Траса з'являється після першої відповіді GPS, а не разом з екраном.
  await view.filter({ hasText: 'М-03' }).waitFor();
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
  // Ярлик з іконки теж відкривається без мережі: воркер віддає сторінку без огляду на ?go=.
  await page.goto(`${site.url}?go=drive`);
  await page.locator('#drive-view').waitFor();
  assert.equal(new URL(page.url()).search, '');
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

test('ярлик «Де я зараз?» (?go=locate) одразу шукає місце й прибирає параметр з адреси', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}?go=locate`, { geolocation: POST });
  await result(page).filter({ hasText: 'Траса М-03' }).waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.deepEqual(errors, []);
  await context.close();
});

test('ярлик «Режим водіння» (?go=drive) відкриває режим водіння, невідомий ярлик лише відкриває застосунок', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}?go=drive`, { geolocation: POST });
  await page.locator('#drive-view').waitFor();
  assert.equal(new URL(page.url()).search, '');
  await page.goto(`${site.url}?go=nonsense`);
  await page.locator('.leaflet-container').waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await page.locator('#drive-view').isHidden(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

// Вигаданий сервер спільної бази: записує надіслані стовпчики й відповідає, як скаже тест.
function fakeServer({ answer = () => ({ ok: true }), posts = [], photo = null } = {}) {
  const sent = [];
  const photoAsked = [];
  const reported = [];
  // offline: сервер недосяжний, як без зв'язку в дорозі.
  const state = { offline: false };
  const cors = { 'access-control-allow-origin': '*' };
  const json = (route, data, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(data) });
  const handler = (route) => {
    if (state.offline) return route.abort();
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname === '/posts') {
      const body = JSON.parse(request.postData());
      sent.push(body);
      const { status, ...data } = answer(body);
      return json(route, data, status);
    }
    if (request.method() === 'POST' && url.pathname === '/error') {
      reported.push(JSON.parse(request.postData()));
      return json(route, { ok: true });
    }
    if (url.pathname === '/posts/photo') {
      photoAsked.push(url.searchParams.get('id'));
      return photo ? route.fulfill({ headers: cors, contentType: 'image/jpeg', body: photo }) : json(route, {}, 404);
    }
    if (url.pathname === '/posts') return json(route, { posts });
    if (url.pathname === '/config') return json(route, {});
    return json(route, {}, 404);
  };
  return { sent, photoAsked, reported, handler, state };
}

// JPEG з канви з дописаним EXIF: поворот «на 90°» (як пише телефон, знятий вертикально) і мітка,
// яка імітує координати GPS. Після обробки в застосунку від EXIF не має лишитися нічого.
const SECRET = 'GPS-50.385618N-30.793733E';
async function jpegWithExif(page) {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 1200;
    const context = canvas.getContext('2d');
    for (let i = 0; i < 400; i++) {
      context.fillStyle = `hsl(${(i * 37) % 360} 70% 50%)`;
      context.fillRect((i * 97) % 1600, (i * 53) % 1200, 120, 90);
    }
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  const raw = Buffer.from(base64, 'base64');
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from(SECRET, 'latin1')]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(exif.length + 2);
  return Buffer.concat([raw.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, exif, raw.subarray(2)]);
}

// «Біля стовпчика» біля відомого М-03, 26 км: форма запису з уже вписаною трасою.
async function openMark(page) {
  await page.click('#at-post');
  await page.locator('#mark').waitFor();
  assert.equal(await page.inputValue('#mark-road'), 'М-03');
  await page.fill('#mark-km', '26');
}

const pickPhoto = async (page, buffer) => {
  await page.setInputFiles('#mark-photo-file', { name: 'stovpchyk.jpg', mimeType: 'image/jpeg', buffer });
  await page.locator('#mark-photo-thumb').waitFor();
};

test('фото стовпчика йде на сервер як JPEG без EXIF, повернуте й зменшене', async () => {
  const server = fakeServer({ answer: () => ({ ok: true, photo: 'saved' }) });
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await openMark(page);
  assert.equal(await page.locator('#mark-photo').isHidden(), !(await page.isChecked('#mark-share')));
  await page.check('#mark-share');
  await page.getByRole('button', { name: 'Додати фото (необов’язково)' }).waitFor();
  const original = await jpegWithExif(page);
  assert.ok(original.includes(SECRET) && original.includes('Exif'), 'вихідне фото має EXIF');
  await pickPhoto(page, original);
  await page.getByRole('button', { name: 'Прибрати фото' }).waitFor();
  await page.click('#mark-save');
  await result(page).filter({ hasText: 'Фото надіслано разом зі стовпчиком' }).waitFor();

  assert.equal(server.sent.length, 1);
  const [post] = server.sent;
  assert.equal(post.ref, 'М-03');
  assert.equal(post.km, 26);
  assert.match(post.photo, /^data:image\/jpeg;base64,/);
  const bytes = Buffer.from(post.photo.split(',')[1], 'base64');
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.ok(bytes.length <= 300 * 1024, `${bytes.length} байтів`);
  assert.equal(bytes.includes('Exif'), false, 'EXIF прибрано');
  assert.equal(bytes.includes(SECRET), false, 'мітки GPS немає');
  // Кадр «боком» повернуто, а довша сторона 1280.
  const size = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, post.photo);
  assert.deepEqual(size, [960, 1280]);
  // Після відправки фото ніде на пристрої не лишається.
  const stored = await page.evaluate(() => [localStorage.getItem('trasa247:mine'), document.querySelector('#mark-photo-thumb').getAttribute('src')]);
  assert.equal(stored[0].includes('base64'), false);
  assert.equal(stored[1], null);
  assert.deepEqual(errors, []);
  await context.close();
});

test('помилка в скрипті застосунку йде на сервер без місця й параметрів адреси, а та сама вдруге не повторюється', async () => {
  const server = fakeServer();
  const { page, context } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  const fail = () => page.evaluate((origin) => dispatchEvent(new ErrorEvent('error', {
    message: `збій на ${origin}/?q=Хрещатик#M-06/500, точка 50.385618`,
    filename: `${origin}/js/mark.js`,
    lineno: 5,
    colno: 2,
    error: new Error('x'),
  })), site.url.replace(/\/$/, ''));
  await fail();
  await fail();
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(server.reported.length, 1);
  const [body] = server.reported;
  assert.equal(body.kind, 'error');
  assert.equal(body.line, 5);
  assert.match(body.source, /^\/js\/mark\.js$/);
  assert.ok(!/Хрещатик|M-06|50\.38|localhost|127\.0\.0\.1/.test(JSON.stringify(body)), JSON.stringify(body));
  await context.close();
});

test('форма запису підставляє розрахункове число, «−1» і «+1» міняють його, а збережене число — те, що в полі', async () => {
  const server = fakeServer({ answer: () => ({ ok: true }) });
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await page.click('#at-post');
  await page.locator('#mark').waitFor();
  // Біля відомого М-03, 26 км розрахунок певний: число вже вписане, а підказка про звірку видна.
  assert.equal(await page.inputValue('#mark-km'), '26');
  assert.equal(await page.locator('#mark-guess').isVisible(), true);
  await page.click('#mark-more');
  assert.equal(await page.inputValue('#mark-km'), '27');
  await page.click('#mark-less');
  await page.click('#mark-less');
  assert.equal(await page.inputValue('#mark-km'), '25');
  await page.check('#mark-share');
  await page.click('#mark-save');
  // Відхилення від розрахунку на цьому місці вимагає підтвердження, тож кнопка просить «Все одно зберегти».
  await page.getByRole('button', { name: 'Все одно зберегти' }).waitFor();
  await page.click('#mark-save');
  await result(page).filter({ hasText: 'М-03' }).waitFor();
  assert.equal(server.sent.length, 1);
  assert.equal(server.sent[0].km, 25);
  assert.deepEqual(errors, []);
  await context.close();
});

test('без галочки «Додати в спільну базу» фото не пропонується, не зберігається й не надсилається', async () => {
  const server = fakeServer();
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await openMark(page);
  await page.check('#mark-share');
  await pickPhoto(page, await jpegWithExif(page));
  // Людина передумала ділитися: фото зникає разом із пропозицією.
  await page.uncheck('#mark-share');
  assert.equal(await page.locator('#mark-photo').isHidden(), true);
  assert.equal(await page.locator('#mark-photo-thumb').isHidden(), true);
  await page.click('#mark-save');
  await result(page).filter({ hasText: 'Збережено: М-03, 26 км' }).waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual(server.sent, []);
  const kept = await page.evaluate(async () => ({
    mine: localStorage.getItem('trasa247:mine'),
    databases: (await indexedDB.databases()).map((d) => d.name),
  }));
  assert.equal(kept.mine.includes('photo'), false);
  assert.equal(kept.databases.includes('trasa247-photos'), false);
  // У режимі водіння фото не пропонуємо: там записує пасажир на ходу.
  assert.equal(await page.locator('#drive-view input[type=file]').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('фото, якого сервер не прийняв (badPhoto), не заважає: стовпчик надсилається знову без нього', async () => {
  const server = fakeServer({ answer: (body) => (body.photo ? { status: 400, error: 'Фото має бути JPEG до 400 КБ.', badPhoto: true } : { ok: true }) });
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await openMark(page);
  await page.check('#mark-share');
  await pickPhoto(page, await jpegWithExif(page));
  await page.click('#mark-save');
  await result(page).filter({ hasText: 'Фото не підійшло серверу' }).waitFor();
  assert.equal(server.sent.length, 2);
  assert.ok(server.sent[0].photo);
  assert.equal(server.sent[1].photo, undefined);
  assert.deepEqual([server.sent[1].ref, server.sent[1].km], ['М-03', 26]);
  await page.click('#more-open');
  await page.locator('#mine summary').click();
  assert.match(await page.locator('#mine-list').innerText(), /Надіслано в спільну базу\. Фото не підійшло серверу/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('фото стовпчика зі спільної бази вантажиться лише за дотиком', async () => {
  const photo = await (async () => {
    const { page, context } = await openPage(browser, site.url);
    const base64 = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 40;
      canvas.height = 30;
      canvas.getContext('2d').fillRect(0, 0, 20, 15);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await context.close();
    return Buffer.from(base64, 'base64');
  })();
  const server = fakeServer({ posts: [{ ref: 'М-03', km: 26, lat: POST.latitude, lon: POST.longitude, photo: 7 }], photo });
  const { page, context, errors } = await openPage(browser, site.url, { api: server.handler });
  await search(page, 'М-03', '26');
  await result(page).filter({ hasText: 'який позначили користувачі' }).waitFor();
  const show = page.getByRole('button', { name: 'Показати фото' });
  await show.waitFor();
  assert.deepEqual(server.photoAsked, []);
  await show.click();
  const view = page.getByRole('img', { name: 'Фото стовпчика' });
  await view.waitFor();
  assert.deepEqual(server.photoAsked, ['7']);
  assert.match(await view.getAttribute('src'), /^blob:/);
  assert.equal(await view.evaluate((image) => image.naturalWidth), 40);
  assert.deepEqual(errors, []);
  await context.close();
});

test('без зв’язку фото спільного стовпчика не вантажиться, а пояснення спокійне', async () => {
  const server = fakeServer({ posts: [{ ref: 'М-03', km: 26, lat: POST.latitude, lon: POST.longitude, photo: 7 }] });
  const { page, context, errors } = await openPage(browser, site.url, { api: server.handler });
  await search(page, 'М-03', '26');
  await page.getByRole('button', { name: 'Показати фото' }).click();
  await page.locator('#photo-note').filter({ hasText: 'Цього фото вже немає' }).waitFor();
  assert.equal(await page.locator('#photo-view').isHidden(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('без зв’язку фото чекає разом зі стовпчиком в IndexedDB і йде після повернення зв’язку', async () => {
  const server = fakeServer({ answer: () => ({ ok: true, photo: 'saved' }) });
  server.state.offline = true;
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST, api: server.handler });
  await openMark(page);
  await page.check('#mark-share');
  await pickPhoto(page, await jpegWithExif(page));
  await page.click('#mark-save');
  await result(page).filter({ hasText: 'стовпчик і фото чекають на надсилання' }).waitFor();
  const waiting = await page.evaluate(() => JSON.parse(localStorage.getItem('trasa247:mine')));
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].photo, 'waiting');
  // Сам знімок у localStorage не лежить.
  assert.equal(JSON.stringify(waiting).includes('base64'), false);
  // Застосунок закрили й відкрили вже зі зв'язком: фото підтягується зі сховища.
  server.state.offline = false;
  await page.reload();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('trasa247:mine'))[0].sent === 'sent');
  assert.equal(server.sent.length, 1);
  assert.match(server.sent[0].photo, /^data:image\/jpeg;base64,/);
  const left = await page.evaluate(async () => {
    const entry = JSON.parse(localStorage.getItem('trasa247:mine'))[0];
    const { readPhoto } = await import('./js/photo-store.js');
    return { photo: entry.photo, stored: await readPhoto(entry.time) };
  });
  assert.deepEqual(left, { photo: 'saved', stored: null });
  assert.deepEqual(errors, []);
  await context.close();
});

// Англійська версія інтерфейсу: ?lang=en, мова браузера й перемикач у меню «Ще».
test('?lang=en: інтерфейс англійською, пошук «M-06 26» відповідає англійською, текст для рятувальників з номером латиницею', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}?lang=en`, { permissions: ['clipboard-read', 'clipboard-write'] });
  await page.locator('#locate', { hasText: 'Where am I?' }).waitFor();
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  assert.equal(new URL(page.url()).search, '', 'параметр прибрано, вибір запам’ятовано');
  assert.match(await page.title(), /^Trasa/);
  assert.equal(await page.getAttribute('meta[name=description]', 'content'), 'Find out which kilometre of a Ukrainian road you are on, or find a point by road number and kilometre.');
  assert.equal(await page.locator('.bar').innerText(), 'Drive\nAt a km post\nMark\nMore');
  assert.equal(await page.getAttribute('#road', 'placeholder'), 'Road, town or address');
  // Біля М-06, 26 км відомих стовпчиків немає (вони починаються з 573 км): відповідь чесна, англійською.
  await search(page, 'M-06', '26');
  await page.locator('#result-title', { hasText: 'М-06, km 26: could not pinpoint' }).waitFor();
  assert.equal(await page.locator('#result-details').innerText(), 'The map shows the nearest known km post: 573.');
  // Відомий стовпчик: текст для рятувальників з номером латиницею.
  await search(page, 'M-03', '26');
  await result(page).filter({ hasText: 'Road М-03, km 26' }).waitFor();
  assert.equal(await page.locator('#result-details').innerText(), 'Based on a km post from OpenStreetMap.');
  await page.getByRole('button', { name: 'Copy for rescuers' }).click();
  await page.getByRole('button', { name: 'Copied' }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^Road M-03, km 26\. Coordinates \(lat, lon\): \d+\.\d{5}, \d+\.\d{5}\. Map: https:\/\/maps\.google\.com\//);
  assert.deepEqual(errors, []);
  await context.close();
});

test('англійська за мовою браузера; перемикач у меню «Ще» міняє мову одразу й запам’ятовує її', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { locale: 'en-GB' });
  await page.locator('#locate', { hasText: 'Where am I?' }).waitFor();
  await page.click('#more-open');
  const menu = page.locator('#more');
  assert.equal(await menu.locator('h2').innerText(), 'More');
  assert.equal(await page.locator('#more-close').innerText(), 'Close');
  assert.match(await menu.innerText(), /Tap the map to see the kilometre at that spot/);
  assert.equal(await menu.getByRole('button', { name: 'English' }).getAttribute('aria-pressed'), 'true');

  await menu.getByRole('button', { name: 'Українська' }).click();
  await menu.locator('h2', { hasText: 'Ще' }).waitFor();
  assert.equal(await page.getAttribute('html', 'lang'), 'uk');
  assert.equal(await page.locator('#locate').innerText(), 'Де я зараз?');
  assert.equal(await page.getAttribute('#road', 'placeholder'), 'Траса, місто або адреса');
  assert.equal(await menu.getByRole('button', { name: 'Українська' }).getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.locator('#locate', { hasText: 'Де я зараз?' }).waitFor();

  await page.click('#more-open');
  await menu.getByRole('button', { name: 'English' }).click();
  await menu.locator('h2', { hasText: 'More' }).waitFor();
  await page.reload();
  await page.locator('#locate', { hasText: 'Where am I?' }).waitFor();
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  assert.deepEqual(errors, []);
  await context.close();
});

test('перемикання мови перекладає вже показану відповідь і режим водіння англійською', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await search(page, 'М-03', '26');
  await result(page).filter({ hasText: 'Траса М-03, 26 км' }).waitFor();
  await page.click('#more-open');
  await page.locator('#lang').getByRole('button', { name: 'English' }).click();
  await page.click('#more-close');
  await result(page).filter({ hasText: 'Road М-03, km 26' }).waitFor();
  assert.match(await result(page).innerText(), /Based on a km post from OpenStreetMap\./);
  assert.match(await page.locator('#ribbon-title').innerText(), /^Km posts on М-03$/);
  await page.click('#demo');
  const view = page.locator('#drive-view');
  await view.filter({ hasText: 'demo, sped up' }).waitFor();
  assert.match(await view.innerText(), /Record km post/);
  await view.getByRole('button', { name: 'SOS: say where I am' }).click();
  assert.match(await page.locator('#sos-text').innerText(), /^This is a demo\./);
  assert.deepEqual(errors, []);
  await context.close();
});

test('SOS у режимі водіння: коли GPS слабшає, у тексті лишається остання точна траса', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST });
  await page.click('#drive');
  await page.locator('#drive-road').filter({ hasText: 'М-03' }).waitFor();
  await page.locator('#drive-km').filter({ hasText: /\d/ }).waitFor();
  await page.click('#drive-sos');
  assert.match(await page.locator('#sos-text').innerText(), /^Траса М-03, 2\d\.\d км\. Координати/);
  await page.click('#sos-close');
  await context.setGeolocation({ ...POST, accuracy: 500 });
  await page.locator('#drive-status').filter({ hasText: 'Сигнал GPS слабкий' }).waitFor();
  await page.click('#drive-sos');
  const text = await page.locator('#sos-text').innerText();
  assert.match(text, /похибка координат близько 500 м/);
  assert.match(text, /Останнє точне місце \(1 хв тому\): Траса М-03, 2\d\.\d км/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('довгий пошук GPS не називається забороною доступу', async () => {
  const { page, context, errors } = await openPage(browser, site.url, { geolocation: POST });
  const fail = (code) => page.evaluate((c) => {
    const answer = (_, failed) => failed({ code: c, PERMISSION_DENIED: 1 });
    navigator.geolocation.getCurrentPosition = answer;
    navigator.geolocation.watchPosition = answer;
  }, code);
  for (const [code, there, driving] of [[3, 'Не вдалося визначити місце', 'шукаю далі'], [1, 'Немає доступу до геолокації', 'Немає доступу']]) {
    await fail(code);
    await page.click('#locate');
    await result(page).filter({ hasText: there }).waitFor();
    await page.click('#at-post');
    await result(page).filter({ hasText: there }).waitFor();
    await page.click('#drive');
    await page.locator('#drive-status').filter({ hasText: driving }).waitFor();
    await page.click('#drive-exit');
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('карта «де бракує стовпчиків»: список за видимою картою, дотик веде до прогалини, «Сховати» прибирає', async () => {
  const { page, context, errors } = await openPage(browser, site.url);
  await page.click('#more-open');
  await page.click('#gaps-open');
  const rows = page.locator('#gaps-list li');
  await rows.first().waitFor();
  assert.equal(await page.locator('#more').isVisible(), false);
  assert.match(await rows.first().innerText(), /^[МН]-\d\d.*: бракує на \d+ км/);
  assert.match(await page.locator('#gaps-note').innerText(), /Наблизьте карту/);
  const before = await page.locator('#gaps-note').innerText();
  const ref = (await rows.first().innerText()).split(':')[0];
  await rows.first().locator('button').click();
  await page.waitForFunction((text) => document.getElementById('gaps-note').textContent !== text, before);
  assert.ok((await rows.first().innerText()).startsWith(`${ref}:`), 'вибрана траса перша в списку');
  assert.equal(await rows.first().locator('button').getAttribute('aria-current'), 'true');
  await page.click('#gaps-close');
  assert.equal(await page.locator('#gaps').isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('ярлик ?go=gaps відкриває карту прогалин, а мова міняється й у списку', async () => {
  const { page, context, errors } = await openPage(browser, `${site.url}?go=gaps&lang=en`);
  await page.locator('#gaps-list li').filter({ hasText: 'km missing' }).first().waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.deepEqual(errors, []);
  await context.close();
});
