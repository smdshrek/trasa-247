import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

// Мінімум сторінки, щоб у Node перемкнути мову так само, як у браузері.
globalThis.location = { href: 'https://trasa247.online/', search: '' };
globalThis.history = { state: null, replaceState() {} };
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };

const { default: uk } = await import('../js/lang/uk.js');
const { default: en } = await import('../js/lang/en.js');
const i18n = await import('../js/i18n.js');
const { t, pickLang, setLang, lang, metres, km, speed, decimal, latinRef, rescueRef, rescueRefs, serverText } = i18n;
const { spokenRef, pickVoice } = await import('../js/voice.js');
const { typedRef, searchRoads } = await import('../js/data.js');

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const CYRILLIC = /[\u0400-\u04FF]/;
const forms = (value) => (typeof value === 'string' ? [value] : Object.values(value));
const holes = (value) => new Set(forms(value).flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1])));

test('у словниках однакові ключі й підстановки', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(uk).sort());
  for (const key of Object.keys(uk)) {
    assert.deepEqual([...holes(en[key])].sort(), [...holes(uk[key])].sort(), key);
    if (typeof uk[key] !== 'string') assert.ok(uk[key].other && en[key].other, `${key}: потрібна форма other`);
  }
});

// Кирилиця в англійських текстах дозволена лише тут (номери трас на знаках тощо). Зараз не потрібна.
const EN_CYRILLIC = new Set([]);
test('англійські тексти не порожні й без кирилиці', () => {
  for (const [key, value] of Object.entries(en)) {
    for (const text of forms(value)) {
      assert.ok(text.trim(), `${key} порожній`);
      if (!EN_CYRILLIC.has(key)) assert.doesNotMatch(text, CYRILLIC, key);
    }
  }
});

test('форми за числом і підстановки', async () => {
  assert.equal(lang(), 'uk');
  assert.equal(t('search.posts', { n: 1, range: '5–9' }), 'стовпчиків: 1, 5–9 км');
  assert.equal(t('section.markMore', { n: 1, ref: 'М-06' }), 'Позначте ще один стовпчик на трасі М-06, і решта розставиться сама.');
  assert.equal(t('section.markMore', { n: 2, ref: 'М-06' }), 'Позначте ще два стовпчики на трасі М-06, і решта розставиться сама.');
  assert.equal(t('немає.такого'), 'немає.такого');
  assert.equal(t('common.roadKm', { ref: 'М-06' }), 'Траса М-06, {km} км');
  await setLang('en');
  assert.equal(lang(), 'en');
  assert.equal(t('search.posts', { n: 1, range: '5' }), '1 km post, km 5');
  assert.equal(t('search.posts', { n: 12, range: '5–9' }), '12 km posts, km 5–9');
  assert.equal(t('section.markMore', { n: 2, ref: 'М-06' }), 'Mark two more km posts on road М-06 and the rest will be filled in.');
  await setLang('uk');
});

test('одиниці, десятковий знак і номери трас для англомовних', async () => {
  assert.deepEqual([metres(300), km('1.5'), speed(90), decimal('771.5')], ['300 м', '1.5 км', '90 км/год', '771,5']);
  assert.equal(rescueRef('Н-18'), 'Н-18');
  assert.equal(spokenRef('Н-18'), 'Н 18');
  await setLang('en');
  assert.deepEqual([metres(300), km('1.5'), speed(90), decimal('771.5')], ['300 m', '1.5 km', '90 km/h', '771.5']);
  assert.equal(latinRef('С-01-02'), 'S-01-02');
  assert.equal(rescueRef('М-06'), 'M-06');
  assert.equal(rescueRef('Н-18'), 'N-18 (Н-18)');
  assert.equal(rescueRefs('Road М-03, km 26'), 'Road M-03, km 26');
  assert.equal(spokenRef('Р-05'), 'R 5');
  await setLang('uk');
});

test('мова з посилання, збереженого вибору й мов браузера', () => {
  assert.equal(pickLang({}), 'uk');
  assert.equal(pickLang({ languages: ['de-DE', 'en-GB', 'uk-UA'] }), 'en');
  assert.equal(pickLang({ languages: ['uk-UA', 'en-US'] }), 'uk');
  assert.equal(pickLang({ languages: ['pl-PL', 'de'] }), 'uk');
  assert.equal(pickLang({ saved: 'uk', languages: ['en-US'] }), 'uk');
  assert.equal(pickLang({ saved: 'en', languages: ['uk'] }), 'en');
  assert.equal(pickLang({ search: '?lang=en', saved: 'uk' }), 'en');
  assert.equal(pickLang({ search: '?go=drive&lang=uk', saved: 'en' }), 'uk');
  assert.equal(pickLang({ search: '?lang=de', saved: 'en' }), 'en');
});

test('голос: український як і раніше, англійський за мовою пристрою', () => {
  const voices = [{ lang: 'en-IN' }, { lang: 'uk-UA' }, { lang: 'en_GB' }, { lang: 'en-US' }];
  assert.equal(pickVoice(voices, 'uk').lang, 'uk-UA');
  assert.equal(pickVoice(voices, 'en', ['uk-UA', 'en-GB']).lang, 'en_GB');
  assert.equal(pickVoice(voices, 'en', ['uk-UA']).lang, 'en-US');
  assert.equal(pickVoice([{ lang: 'en-IN' }], 'en').lang, 'en-IN');
  assert.equal(pickVoice([{ lang: 'de-DE' }], 'en'), undefined);
});

test('номер траси латиницею, як пишуть англійською', () => {
  assert.equal(typedRef('N-11'), 'Н-11');
  assert.equal(typedRef('r5'), 'Р-05');
  assert.equal(typedRef('s010203'), 'С-01-02-03');
  assert.equal(typedRef('M-06'), 'М-06');
  assert.equal(typedRef(' m06 '), 'М-06');
  const catalog = [{ ref: 'Н-11' }, { ref: 'М-06' }];
  assert.deepEqual(searchRoads(catalog, 'n11').map((r) => r.ref), ['Н-11']);
});

test('відповіді сервера: відомі перекладаються, невідомі як є, без тексту — за кодом', async () => {
  const worker = await read('server/worker.js');
  for (const [key, value] of Object.entries(uk)) {
    if (key.startsWith('server.') && !value.includes('{')) assert.ok(worker.includes(`'${value}'`), `${key} немає в server/worker.js`);
  }
  assert.equal(serverText('Увійдіть знову.', 401), 'Увійдіть знову.');
  assert.equal(serverText(undefined, 502), 'відповідь сервера 502');
  await setLang('en');
  assert.equal(serverText('Увійдіть знову.', 401), 'Please sign in again.');
  assert.equal(serverText('Щось нове.', 400), 'Щось нове.');
  assert.equal(serverText(undefined, 502), 'server answered 502');
  await setLang('uk');
});

// Теги index.html з атрибутами data-i18n*.
async function pageTags() {
  const page = await read('index.html');
  return [...page.matchAll(/<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g)].map((m) => ({
    name: m[1],
    attrs: Object.fromEntries([...m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? ''])),
    after: page.slice(m.index + m[0].length),
  }));
}

test('кожен data-i18n у index.html є в обох словниках і збігається з текстом сторінки', async () => {
  let count = 0;
  for (const { name, attrs, after } of await pageTags()) {
    for (const [attr, key] of Object.entries(attrs)) {
      if (!attr.startsWith('data-i18n')) continue;
      count++;
      assert.ok(key in uk && key in en, `${key} немає в словнику`);
      if (attr === 'data-i18n') {
        const inner = after.slice(0, after.indexOf(`</${name}>`));
        assert.doesNotMatch(inner, /</, `${key}: усередині не має бути інших тегів`);
        assert.equal(inner.replace(/\s+/g, ' ').trim(), uk[key], key);
      } else {
        const target = attr.slice('data-i18n-'.length);
        assert.equal(attrs[target], uk[key], `${key} (${target})`);
      }
    }
  }
  assert.ok(count > 80, `знайдено лише ${count}`);
});

const jsFiles = async () =>
  (await readdir(new URL('js/', root), { recursive: true })).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.js'));
const withoutComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[\s;,)}\]])\/\/.*$/, '$1'));

// Кирилиця в коді поза uk.js: лише літери номерів трас (М, Н, Р, Т, О, С) і ці місця.
const CODE_CYRILLIC = {
  'data.js': ['А-ЯІЇЄҐ', 'а-яіїєґ', 'Кропивницький', 'Київ'], // класи символів у розборі номера й міста, яких бракує в places.json
};
test('у js/ немає українських текстів поза словником uk.js', async () => {
  const found = [];
  for (const file of await jsFiles()) {
    if (file === 'lang/uk.js') continue;
    withoutComments(await read(`js/${file}`)).forEach((line, i) => {
      let rest = line;
      for (const allowed of CODE_CYRILLIC[file] ?? []) rest = rest.replaceAll(allowed, '');
      const runs = (rest.match(/[\u0400-\u04FF]+/g) ?? []).filter((run) => !/^[МНРТОС]+$/.test(run));
      if (runs.length) found.push(`js/${file}:${i + 1}: ${runs.join(', ')}`);
    });
  }
  assert.deepEqual(found, []);
});

// Ключі з шаблонів (`photo.${fate}`) і ті, що шукаються за текстом (server.*).
const DYNAMIC = ['ribbon.', 'photo.', 'account.', 'contact.', 'signin.', 'mine.waiting', 'server.'];
const NOT_KEYS = new Set(['map.pmtiles']); // ім'я файлу, не текст
test('ключі з коду є в словнику, а словник без зайвих ключів', async () => {
  const used = new Set();
  const sources = [await read('index.html')];
  for (const file of await jsFiles()) if (!file.startsWith('lang/')) sources.push(await read(`js/${file}`));
  const groups = new Set(Object.keys(uk).map((key) => key.split('.')[0]));
  for (const source of sources) {
    for (const [, key] of source.matchAll(/['"]([a-z]+\.[A-Za-z]+)['"]/g)) {
      if (!groups.has(key.split('.')[0]) || NOT_KEYS.has(key)) continue;
      assert.ok(key in uk, `${key} немає в словнику`);
      used.add(key);
    }
  }
  const unused = Object.keys(uk).filter((key) => !used.has(key) && !DYNAMIC.some((prefix) => key.startsWith(prefix)));
  assert.deepEqual(unused, []);
});

test('словники в кеші застосунку: працюють без інтернету', async () => {
  const worker = await read('sw.js');
  for (const file of ['js/i18n.js', 'js/lang/uk.js', 'js/lang/en.js']) assert.ok(worker.includes(`'${file}'`), file);
});
