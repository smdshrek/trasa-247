import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanQuery, shape, shapePhoton, dedupe, makeGeocoder, nearestHouse } from '../server/geocode.js';
import { latin, localName, isRussian } from '../server/names.js';
import worker from '../server/worker.js';
import { localDb } from '../server/local.mjs';

test('скорочення типів вулиць розгортаються, а зайві слова, коми й пробіли прибираються', () => {
  assert.equal(cleanQuery('вул. Шевченка 5, м. Львів'), 'вулиця Шевченка 5, Львів');
  assert.equal(cleanQuery('  Київ,  просп. Перемоги буд. 22а ,'), 'Київ, проспект Перемоги 22а');
  assert.equal(cleanQuery('вул.Шевченка 5'), 'вулиця Шевченка 5');
  assert.equal(cleanQuery('Київ, пров. Тихий 3'), 'Київ, провулок Тихий 3');
  assert.equal(cleanQuery('пл. Ринок 1, Львів'), 'площа Ринок 1, Львів');
  assert.equal(cleanQuery('бульв. Лесі Українки, Київ'), 'бульвар Лесі Українки, Київ');
  assert.equal(cleanQuery('б-р Шевченка 10'), 'бульвар Шевченка 10');
  assert.equal(cleanQuery('наб. Дніпровська'), 'набережна Дніпровська');
  assert.equal(cleanQuery('Андріївський узв. 2'), 'Андріївський узвіз 2');
  assert.equal(cleanQuery('Харківське ш. 5'), 'Харківське шосе 5');
  assert.equal(cleanQuery('пр-т Науки 1'), 'проспект Науки 1');
  assert.equal(cleanQuery('вул Лісова 7'), 'вулиця Лісова 7');
  // Повні слова й звичайні слова з тих самих літер не чіпаємо.
  assert.equal(cleanQuery('Площа Ринок 1'), 'Площа Ринок 1');
  assert.equal(cleanQuery('Алея Героїв, ал 5'), 'Алея Героїв, ал 5');
  assert.equal(cleanQuery('х'.repeat(300)).length, 120);
});

const house = { lat: '50.4474', lon: '30.5221', category: 'building', addresstype: 'building', name: '', address: { house_number: '22', road: 'вулиця Хрещатик', city: 'Київ', state: 'Київ' } };
const village = { lat: '49.5', lon: '24.1', category: 'place', type: 'village', addresstype: 'village', name: 'Ольшаниця', address: { village: 'Ольшаниця', county: 'Львівський район', state: 'Львівська область' } };
const square = { lat: '49.8419', lon: '24.0315', category: 'place', type: 'square', addresstype: 'square', name: 'площа Ринок', address: { square: 'площа Ринок', city: 'Львів', state: 'Львівська область' } };
const street = { lat: '49.84', lon: '24.03', category: 'highway', type: 'residential', addresstype: 'road', name: 'вулиця Шевченка', address: { road: 'вулиця Шевченка', city: 'Львів', state: 'Львівська область' } };

test('відповідь Nominatim стає зрозумілою адресою', () => {
  assert.deepEqual(shape(house), { title: 'вулиця Хрещатик, 22', detail: 'Київ', lat: 50.4474, lon: 30.5221, kind: 'house', zoom: 18 });
  assert.deepEqual(shape(village), { title: 'Ольшаниця', detail: 'Львівський район, Львівська область', lat: 49.5, lon: 24.1, kind: 'village', zoom: 14 });
  assert.deepEqual(shape(street), { title: 'вулиця Шевченка', detail: 'Львів, Львівська область', lat: 49.84, lon: 24.03, kind: 'street', zoom: 16 });
  assert.deepEqual(shape(square), { title: 'площа Ринок', detail: 'Львів, Львівська область', lat: 49.8419, lon: 24.0315, kind: 'square', zoom: 17 });
  assert.equal(shape({ lat: 'x', lon: '1' }), null);
  assert.equal(shape({ lat: '1', lon: '2', address: {} }), null);
});

test('однакові результати лишаються раз', () => {
  const one = shape(house);
  assert.equal(dedupe([one, { ...one }, shape(village)]).length, 2);
});

// Годинник і пауза підмінені: час іде лише коли просить код.
function lab(answer) {
  const calls = [];
  let time = 1_000_000;
  const pauses = [];
  const geocoder = makeGeocoder({
    base: 'https://geo.example',
    now: () => time,
    pause: async (ms) => {
      pauses.push(ms);
      time += ms;
    },
    fetchImpl: async (url, { headers }) => {
      calls.push({ url: new URL(url), headers });
      return { ok: true, json: async () => (typeof answer === 'function' ? answer(new URL(url)) : answer) };
    },
  });
  return { geocoder, calls, pauses, tick: (ms) => (time += ms) };
}

test('пошук іде в Nominatim з назвою застосунку й українською, лише по Україні', async () => {
  const { geocoder, calls } = lab([house]);
  const list = await geocoder.search('вул. Хрещатик 22, Київ', { near: { lat: 50.4, lon: 30.5 } });
  assert.equal(list[0].title, 'вулиця Хрещатик, 22');
  const { url, headers } = calls[0];
  assert.equal(url.pathname, '/search');
  assert.equal(url.searchParams.get('q'), 'вулиця Хрещатик 22, Київ');
  assert.equal(url.searchParams.get('countrycodes'), 'ua');
  assert.equal(url.searchParams.get('accept-language'), 'uk');
  assert.equal(url.searchParams.get('viewbox'), '29,51.4,32,49.4');
  assert.match(headers['user-agent'], /Trasa247/);
});

test('короткий запит не йде нікуди, повторний береться з пам’яті', async () => {
  const { geocoder, calls } = lab([village]);
  assert.deepEqual(await geocoder.search('ab'), []);
  assert.equal(calls.length, 0);
  await geocoder.search('Ольшаниця');
  await geocoder.search('  ольшаниця ');
  assert.equal(calls.length, 1);
  // Добу пам’ять тримає, потім питаємо знову.
});

test('запити до Nominatim йдуть не частіше ніж раз на секунду', async () => {
  const { geocoder, calls, pauses } = lab([village]);
  await Promise.all(['Ольшаниця', 'Вовчухи', 'Брюховичі'].map((q) => geocoder.search(q)));
  assert.equal(calls.length, 3);
  assert.equal(pauses.length, 2);
  assert.ok(pauses.every((ms) => ms >= 1000 - 5));
});

test('надто довга черга отримує «зайнято»', async () => {
  const { geocoder } = lab([village]);
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => geocoder.search(`Село ${i}`)));
  assert.ok(results.some((r) => r.status === 'rejected' && r.reason.name === 'Error' && /зайнятий/.test(r.reason.message)));
  assert.ok(results.some((r) => r.status === 'fulfilled'));
});

test('назва місця за координатами', async () => {
  const { geocoder, calls } = lab({ ...house });
  const place = await geocoder.reverse({ lat: 50.44742, lon: 30.52211 });
  assert.equal(place.title, 'вулиця Хрещатик, 22');
  assert.equal(place.town, 'Київ');
  assert.equal(calls[0].url.pathname, '/reverse');
  assert.equal(calls[0].url.searchParams.get('lat'), '50.44742');
  const lab2 = lab({ error: 'Unable to geocode' });
  assert.equal(await lab2.geocoder.reverse({ lat: 0, lon: 0 }), null);
});

const feature = (properties, lon = 30.52, lat = 50.45) => ({ geometry: { coordinates: [lon, lat] }, properties: { countrycode: 'UA', ...properties } });

test('підказка Photon стає адресою; чужа країна й безіменне відкидаються', () => {
  assert.deepEqual(shapePhoton(feature({ osm_key: 'highway', osm_value: 'primary', name: 'вулиця Хрещатик', city: 'Київ' })), { title: 'вулиця Хрещатик', detail: 'Київ', lat: 50.45, lon: 30.52, kind: 'street', zoom: 16 });
  const bank = shapePhoton(feature({ osm_key: 'amenity', osm_value: 'bank', name: 'Таскомбанк', street: 'вулиця Хрещатик', housenumber: '18/2', city: 'Київ' }));
  assert.equal(bank.title, 'вулиця Хрещатик, 18/2');
  assert.equal(bank.kind, 'house');
  const town = shapePhoton(feature({ osm_key: 'place', osm_value: 'town', name: 'Бориспіль', state: 'Київська область' }));
  assert.deepEqual([town.title, town.detail, town.kind], ['Бориспіль', 'Київська область', 'town']);
  const place = shapePhoton(feature({ osm_key: 'place', osm_value: 'square', name: 'площа Ринок', city: 'Львів' }));
  assert.deepEqual([place.title, place.kind], ['площа Ринок', 'square']);
  assert.equal(shapePhoton(feature({ osm_key: 'place', osm_value: 'town', name: 'Краків', countrycode: 'PL' })), null);
  assert.equal(shapePhoton(feature({ osm_key: 'highway', osm_value: 'primary' })), null);
});

const point = { lat: 49.8021, lon: 24.0075 };
const home = (street, housenumber, north) => feature({ osm_key: 'building', street, housenumber }, point.lon, point.lat + north / 111320);

test('найближчий будинок: спершу на своїй вулиці, далекі й без номера не беремо', () => {
  const list = [home('Тролейбусна вулиця', '7', 20), home('вулиця Наукова', '5', 60), home('Наукова вулиця', '3', 90), home('Наукова вулиця', undefined, 5)];
  assert.deepEqual(nearestHouse(list, point, ['Наукова вулиця']), { street: 'вулиця Наукова', number: '5', meters: 60, same: true });
  assert.equal(nearestHouse(list, point, ['вулиця Інша']).number, '7');
  assert.equal(nearestHouse([home('Наукова вулиця', '5', 400)], point, ['Наукова вулиця']), null);
  assert.equal(nearestHouse(undefined, point), null);
});

test('на дорозі без номера показуємо вулицю й найближчий будинок на ній', async () => {
  const kiosk = { lat: '49.802', lon: '24.007', category: 'shop', type: 'kiosk', addresstype: 'shop', name: 'Кіоск', address: { road: 'Trolleybus Street', city: 'Lviv' } };
  const road = { lat: '49.8021', lon: '24.0075', category: 'highway', type: 'secondary', addresstype: 'road', name: 'Naukova Street', namedetails: { name: 'Наукова вулиця' }, address: { road: 'Naukova Street', city: 'Lviv' } };
  const state = { houses: [home('Тролейбусна вулиця', '7', 20), home('Наукова вулиця', '5', 50)], down: false };
  const { geocoder, calls } = lab((url) => {
    if (url.host !== 'geo.example') {
      if (state.down) throw new Error('boom');
      return { features: state.houses };
    }
    return url.searchParams.get('zoom') === '17' ? road : kiosk;
  });
  // Photon мовчить: лишається вулиця, і ця неповна відповідь не запам'ятовується.
  state.down = true;
  const poor = await geocoder.reverse(point, { lang: 'en' });
  assert.equal(poor.title, 'Naukova Street');
  assert.equal(poor.nearest, undefined);
  state.down = false;
  const place = await geocoder.reverse(point, { lang: 'en' });
  assert.equal(place.title, 'Naukova Street, 5');
  assert.equal(place.detail, 'Lviv');
  assert.deepEqual(place.nearest, { title: 'Naukova Street, 5', meters: 50 });
  const count = calls.length;
  await geocoder.reverse(point, { lang: 'en' });
  assert.equal(calls.length, count);
  // На своїй вулиці номерів немає: вулиця лишається своя, а будинок названо окремо.
  state.houses = [home('Тролейбусна вулиця', '7', 20)];
  const other = await geocoder.reverse(point);
  assert.equal(other.title, 'Naukova Street');
  assert.deepEqual(other.nearest, { title: 'Тролейбусна вулиця, 7', meters: 20 });
});

test('проїзд, підписаний лише російською, не дає російської назви вулиці', async () => {
  const address = { road: 'Научная улица', city: 'Львів', state: 'Львівська область' };
  const lane = { lat: '49.8021', lon: '24.0075', category: 'highway', type: 'service', addresstype: 'road', name: '', namedetails: { 'name:ru': 'Научная улица' }, address };
  const bank = { ...lane, category: 'amenity', type: 'bank', addresstype: 'amenity', namedetails: { name: 'Банк' }, address: { ...address, house_number: '64' } };
  const street = { ...lane, type: 'secondary', namedetails: { name: 'Наукова вулиця', 'name:ru': 'Научная улица' }, address: { ...address, road: 'Наукова вулиця' } };
  const houses = [home('Наукова вулиця', '5', 50)];
  const ask = (at, road, list) => lab((url) => (url.host !== 'geo.example' ? { features: list } : url.searchParams.get('zoom') === '17' ? road : at)).geocoder.reverse(point);
  for (const [at, road] of [[lane, lane], [bank, lane], [bank, street]]) {
    const place = await ask(at, road, houses);
    assert.equal(place.title, 'Наукова вулиця, 5');
    assert.equal(place.detail, 'Львів, Львівська область');
    assert.equal(place.nearest.meters, 50);
  }
  // Будинків поруч немає: називаємо лише місто.
  const bare = await ask(lane, lane, []);
  assert.deepEqual([bare.title, bare.detail], ['Львів', 'Львівська область']);
  // Навіть коли російська назва записана як основна.
  const local = { ...lane, namedetails: { name: 'Научная улица' } };
  assert.equal((await ask(local, local, [])).title, 'Львів');
  // Є українська: беремо її, а номер впізнаємо за місцевою назвою.
  const both = { ...lane, namedetails: { name: 'Киевская улица', 'name:uk': 'Київська вулиця' }, address: { ...address, road: 'Київська вулиця' } };
  assert.equal((await ask(both, both, [home('Киевская улица', '7', 30)])).title, 'Київська вулиця, 7');
});

test('англійська назва складається з української, російська не показується', () => {
  assert.equal(localName('вулиця Івана Чендея', 'en'), 'Ivana Chendeia Street');
  assert.equal(localName('Майдан Героїв', 'en'), 'Heroiv Square');
  assert.equal(localName('Республіка Крим', 'uk'), 'Автономна Республіка Крим');
  assert.equal(localName('Naukova Street', 'en'), 'Naukova Street');
  assert.equal(localName('вулиця Івана Чендея', 'uk'), 'вулиця Івана Чендея');
  for (const [from, to] of [['Згорани', 'Zghorany'], ['Знам’янка', 'Znamianka'], ['Їжакевича', 'Yizhakevycha'], ['Юрій', 'Yurii'], ['Щастя', 'Shchastia'], ['7-Б', '7-B']]) assert.equal(latin(from), to);
  for (const name of ['Научная улица', 'Киевская', 'Kievskaya Street', 'Ekaterininskaya Street']) assert.ok(isRussian(name), name);
  for (const name of ['вулиця Святого Миколая', 'Наукова вулиця', 'проспект Кірова', 'Київська', 'набережна Дуная', 'Kyivska Street', 'проїзд Тихий']) assert.ok(!isRussian(name), name);
});

test('англійською вулиця без англійської назви й номер будинку пишуться латинкою', async () => {
  const road = { lat: '48.62', lon: '22.29', category: 'highway', type: 'residential', addresstype: 'road', name: 'вулиця Івана Чендея', namedetails: { name: 'вулиця Івана Чендея' }, address: { road: 'вулиця Івана Чендея', city: 'Uzhhorod' } };
  const { geocoder } = lab((url) => (url.host !== 'geo.example' ? { features: [home('вулиця Івана Чендея', '7-Б', 40)] } : road));
  assert.equal((await geocoder.reverse(point, { lang: 'en' })).title, 'Ivana Chendeia Street, 7-B');
});

test('підказка з російською назвою отримує українську з Nominatim, а без неї зникає', async () => {
  const found = (id, names, road) => ({ osm_type: 'way', osm_id: id, lat: '44.95', lon: '34.1', category: 'highway', type: 'primary', addresstype: 'road', name: road, namedetails: names, address: { road, city: 'Сімферополь' } });
  const street = (osm_id, name) => feature({ osm_key: 'highway', osm_value: 'primary', osm_type: 'W', osm_id, name, city: 'Сімферополь' });
  const { geocoder, calls } = lab((url) =>
    url.host === 'geo.example'
      ? [found(1, { name: 'Киевская улица', 'name:uk': 'Київська вулиця' }, 'Київська вулиця'), found(2, { name: 'Екатерининская улица' }, 'Екатерининская улица')]
      : { features: [street(1, 'Киевская улица'), street(2, 'Екатерининская улица'), street(3, 'Поштова вулиця')] },
  );
  assert.deepEqual((await geocoder.suggest('Сімферополь вулиця')).map((r) => r.title), ['Київська вулиця', 'Поштова вулиця']);
  assert.equal(calls[1].url.pathname, '/lookup');
  assert.equal(calls[1].url.searchParams.get('osm_ids'), 'W1,W2');
});

test('підказки під час набору йдуть у Photon, а коли він мовчить, у Nominatim', async () => {
  const hosts = [];
  const fail = { photon: false };
  let time = 5_000_000;
  const geocoder = makeGeocoder({
    base: 'https://nominatim.example',
    photon: 'https://photon.example',
    now: () => time,
    pause: async (ms) => {
      time += ms;
    },
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      hosts.push(parsed.host + parsed.pathname);
      if (parsed.host === 'photon.example') {
        if (fail.photon) return { ok: false, status: 503 };
        assert.equal(parsed.searchParams.get('q'), 'Київ Хрещат');
        assert.equal(parsed.searchParams.get('lat'), '50.4');
        return { ok: true, json: async () => ({ features: [feature({ osm_key: 'highway', osm_value: 'primary', name: 'вулиця Хрещатик', city: 'Київ' }), feature({ osm_key: 'highway', osm_value: 'primary', name: 'вулиця Хрещатик', city: 'Київ' })] }) };
      }
      return { ok: true, json: async () => [house] };
    },
  });
  const near = { lat: 50.4, lon: 30.5 };
  const list = await geocoder.suggest('Київ Хрещат', { near });
  assert.deepEqual(list.map((r) => r.title), ['вулиця Хрещатик']);
  assert.deepEqual(hosts, ['photon.example/api/']);
  fail.photon = true;
  assert.equal((await geocoder.suggest('Київ Хрещатик 2', { near }))[0].title, 'вулиця Хрещатик, 22');
  assert.deepEqual(hosts.slice(1), ['photon.example/api/', 'nominatim.example/search']);
});

const SITE = 'https://site.example';
const newEnv = (geocoder) => ({ DB: localDb(), SALT: 'test', ALLOWED_ORIGIN: SITE, geocoder });
const call = async (env, path, { origin = SITE, method = 'GET' } = {}) => {
  const headers = { 'cf-connecting-ip': '10.0.0.1', ...(origin && { origin }) };
  const response = await worker.fetch(new Request(`https://api.example${path}`, { method, headers }), env);
  return { status: response.status, data: await response.json().catch(() => null) };
};

test('сервер віддає адреси лише своєму сайту й з обмеженням на добу', async () => {
  const seen = [];
  const env = newEnv({
    search: async (q, options) => (seen.push([q, options]), [shape(house)]),
    suggest: async () => [{ title: 'підказка', detail: '', lat: 1, lon: 2, kind: 'street', zoom: 16 }],
    reverse: async () => shape(street),
  });
  const ok = await call(env, '/geocode?q=%D0%A5%D1%80%D0%B5%D1%89%D0%B0%D1%82%D0%B8%D0%BA+22&lat=50.4&lon=30.5&lang=uk');
  assert.equal(ok.status, 200);
  assert.equal(ok.data.results[0].title, 'вулиця Хрещатик, 22');
  assert.deepEqual(seen[0][1], { lang: 'uk', near: { lat: 50.4, lon: 30.5 } });
  assert.equal((await call(env, '/reverse?lat=49.84&lon=24.03')).data.place.title, 'вулиця Шевченка');
  assert.equal((await call(env, '/suggest?q=abcd')).data.results[0].title, 'підказка');
  assert.equal((await call(env, '/reverse?lat=abc&lon=24')).status, 400);
  assert.equal((await call(env, '/geocode?q=abc', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, '/geocode?q=abc', { method: 'POST' })).status, 405);
  assert.equal((await call(env, `/geocode?q=${'a'.repeat(250)}`)).status, 400);
});

test('збій чи завантаженість сервісу адрес не валить сервер', async () => {
  const { Busy } = await import('../server/geocode.js');
  assert.equal((await call(newEnv({ search: async () => { throw new Error('boom'); } }), '/geocode?q=abcd')).status, 502);
  assert.equal((await call(newEnv({ search: async () => { throw new Busy('x'); } }), '/geocode?q=abcd')).status, 503);
});

test('денний ліміт пошуку адрес', async () => {
  const env = newEnv({ search: async () => [] });
  const limit = worker.limits.geo;
  let last;
  for (let i = 0; i <= limit; i++) last = await call(env, '/geocode?q=abcd');
  assert.equal(last.status, 429);
});
