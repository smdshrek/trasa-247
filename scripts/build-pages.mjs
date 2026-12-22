// Будує сторінки трас державного значення в roads/ та sitemap.xml, щоб їх знаходили пошуковики.
// Беруться лише дані OpenStreetMap із data/: спільна база користувачів сюди не потрапляє.
// Запуск (після оновлення даних): node scripts/build-pages.mjs
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { kmHash, roadHash, unpackLine } from '../js/data.js';
import { buildGraph, haversine, locate } from '../js/geo.js';

const root = new URL('../', import.meta.url);
const SITE = 'https://trasa247.online';
const CATEGORIES = {
  М: ['Міжнародні траси (М)', 'Автомобільна дорога міжнародного значення'],
  Н: ['Національні траси (Н)', 'Автомобільна дорога національного значення'],
  Р: ['Регіональні траси (Р)', 'Автомобільна дорога регіонального значення'],
  Т: ['Територіальні траси (Т)', 'Автомобільна дорога територіального значення'],
};

// Кілометр пункту називаємо лише поруч із відомим стовпчиком: перевірка на самих стовпчиках
// показала, що до 10 км від нього похибка в 9 випадках з 10 не більша за 0,4 км.
const NEAR_POST = 10000;

export function withKm(places, lines, posts) {
  if (posts.length < 2) return places.map(([name, town]) => ({ name, town }));
  const graph = buildGraph(lines.map(unpackLine));
  return places.map(([name, town, lat, lon]) => {
    // Беремо стовпчики не далі 30 км, як і застосунок; без стовпчика поруч не рахуємо взагалі.
    const near = lat ? posts.map((p) => ({ p, meters: haversine(p, { lat, lon }) })).filter((n) => n.meters <= 30000) : [];
    const found = near.some((n) => n.meters <= NEAR_POST) && locate(graph, { lat, lon }, near.map((n) => n.p));
    const km = found?.sure && found.meters <= NEAR_POST && found.km >= 0 ? Math.round(found.km) : null;
    return { name, town, km };
  });
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const byRef = (a, b) => a.localeCompare(b, 'uk', { numeric: true });
export const slug = (ref) => roadHash(ref).slice(1).toLowerCase();

// Хлібні крихти для пошуковиків: JSON-LD не виконується, тож політика CSP його не блокує.
const breadcrumbs = (items) => `  <script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
}).replaceAll('<', '\\u003c')}</script>\n`;

const page = ({ title, description, url, body, crumbs }) => `<!doctype html>
<html lang="uk">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="uk_UA">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:image" content="${SITE}/og.png">
  <meta name="theme-color" content="#0b5d3b">
  <link rel="icon" href="../icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="road.css">
${breadcrumbs(crumbs)}</head>
<body>
  <header><a href="../">Траса 24/7</a><a href="tel:112" class="sos">112</a></header>
  <main>
${body}
  </main>
  <footer>Дані: © учасники <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, ліцензія ODbL. <a href="../privacy.html">Політика приватності</a></footer>
</body>
</html>
`;

function roadPage({ ref, name, kms, places }, branches, { parent, prev, next }) {
  const title = `Траса ${ref}${name ? `: ${name}` : ''} | кілометрові стовпчики`;
  const description = `${CATEGORIES[ref[0]][1]} ${ref}${name ? ` ${name}` : ''}. Дізнайтеся, на якому кілометрі ви зараз, або знайдіть точку за кілометром.`;
  const link = (km) => `../${kmHash(ref, km)}`;
  const posts = kms.length
    ? `    <h2>Відомі стовпчики: ${kms.length}</h2>
    <p>Торкніться кілометра, щоб побачити це місце на карті.</p>
    <ul class="kms">
${kms.map((km) => `      <li><a href="${link(km)}">${String(km).replace('.', ',')}</a></li>`).join('\n')}
    </ul>`
    : `    <h2>Відомих стовпчиків ще немає</h2>
    <p>Якщо ви їдете цією трасою, позначте стовпчик у застосунку: кнопка «Біля стовпчика».</p>`;
  const bold = ({ name, town }) => (town ? `<strong>${escape(name)}</strong>` : escape(name));
  const placeItem = (p) => (p.km == null
    ? `      <li>${bold(p)}</li>`
    : `      <li><a href="${link(p.km)}">${bold(p)} ≈ ${p.km} км</a></li>`);
  const along = places.length
    ? `
    <h2>Населені пункти вздовж траси: ${places.length}</h2>
    <p>У порядку вздовж дороги, міста й селища виділені.${places.some((p) => p.km != null) ? ' Кілометр приблизний: торкніться, щоб побачити місце на карті.' : ''}</p>
    <ul class="places">
${places.map(placeItem).join('\n')}
    </ul>`
    : '';
  const related = branches.length
    ? `
    <h2>Відгалуження та під’їзди</h2>
    <ul class="roads">
${branches.map(item).join('\n')}
    </ul>`
    : '';
  const neighbours = [prev, next].filter(Boolean);
  const nearby = parent || neighbours.length
    ? `
    <h2>Інші траси</h2>
    <ul class="roads">
${[parent, ...neighbours].filter(Boolean).map(item).join('\n')}
    </ul>`
    : '';
  const body = `    <p class="crumbs"><a href="./">Усі траси</a></p>
    <h1>Траса ${ref}</h1>
${name ? `    <p class="name">${escape(name)}</p>\n` : ''}    <p>${CATEGORIES[ref[0]][1]}.</p>
    <p><a class="button" href="../${roadHash(ref)}">Показати трасу на карті</a></p>
${posts}${along}${related}${nearby}
    <h2>Зупинилися на цій трасі?</h2>
    <p>Відкрийте <a href="../">застосунок</a> й натисніть «Де я зараз?»: він назве кілометр, якщо поруч є відомі стовпчики, і дасть скопіювати координати для рятувальників чи евакуатора.</p>`;
  const url = `${SITE}/roads/${slug(ref)}.html`;
  return page({ title, description, url, body, crumbs: [['Траса 24/7', `${SITE}/`], ['Усі траси', `${SITE}/roads/`], [`Траса ${ref}`, url]] });
}

const item = ({ ref, name }) => `      <li><a href="${slug(ref)}.html"><strong>${ref}</strong>${name ? ` ${escape(name)}` : ''}</a></li>`;

function indexPage(list) {
  const groups = Object.entries(CATEGORIES)
    .map(([letter, [heading]]) => `    <h2>${heading}</h2>
    <ul class="roads">
${list.filter((road) => road.ref[0] === letter).map(item).join('\n')}
    </ul>`)
    .join('\n');
  return page({
    title: 'Траси України: кілометрові стовпчики | Траса 24/7',
    description: 'Список трас України державного значення (М, Н, Р, Т) з відомими кілометровими стовпчиками.',
    url: `${SITE}/roads/`,
    crumbs: [['Траса 24/7', `${SITE}/`], ['Усі траси', `${SITE}/roads/`]],
    body: `    <h1>Траси України</h1>
    <p>Дороги державного значення. Місцеві дороги (О, С) шукайте в <a href="../">застосунку</a>. Знаєте стовпчик, якого тут немає? <a href="contribute.html">Додайте його</a>.</p>
${groups}`,
  });
}

// Сторінка для тих, хто готовий допомогти: що робити й де стовпчиків бракує найбільше.
// Рахуємо лише дані OpenStreetMap, без спільної бази користувачів.
const FEW = 5;
function contributePage(list) {
  const state = list.filter((r) => r.ref.length === 4 && 'МНРТ'.includes(r.ref[0]));
  const none = state.filter((r) => !r.kms.length);
  const few = state.filter((r) => r.kms.length > 0 && r.kms.length < FEW);
  const group = (title, roads, note) => (roads.length
    ? `    <h2>${title}: ${roads.length}</h2>
    <p>${note}</p>
    <ul class="roads">
${roads.map(item).join('\n')}
    </ul>`
    : '');
  const url = `${SITE}/roads/contribute.html`;
  return page({
    title: 'Додати кілометровий стовпчик | Траса 24/7',
    description: 'Як позначити кілометровий стовпчик за пів хвилини й на яких трасах України їх бракує найбільше.',
    url,
    crumbs: [['Траса 24/7', `${SITE}/`], ['Усі траси', `${SITE}/roads/`], ['Додати стовпчик', url]],
    body: `    <p class="crumbs"><a href="./">Усі траси</a></p>
    <h1>Додати кілометровий стовпчик</h1>
    <p>Відомих стовпчиків поки мало, тому на багатьох ділянках застосунок не може назвати кілометр. Кожен записаний стовпчик це покращує для всіх водіїв.</p>
    <h2>Як це зробити за пів хвилини</h2>
    <ol>
      <li>Відкрийте <a href="../">застосунок</a> і додайте його на головний екран телефона.</li>
      <li>Біля стовпчика натисніть «Біля стовпчика». Не на місці? Натисніть «Позначити» й торкніться карти.</li>
      <li>Введіть число з таблички. Якщо воно не сходиться із сусідніми, застосунок попередить.</li>
      <li>Поставте галочку «Додати в спільну базу»: після перевірки стовпчик побачать усі.</li>
    </ol>
    <p><strong>За кермом телефоном не користуйтеся.</strong> У режимі водіння стовпчик записує пасажир кнопкою «Записати стовпчик».</p>
    <p>Скільки відомо зараз: стовпчики є на ${state.length - none.length} трасах із ${state.length} державного значення. <a href="../?go=gaps">Показати на карті, де їх бракує</a>.</p>
${group('Траси без жодного стовпчика', none, 'Тут кожен записаний стовпчик особливо корисний.')}
${group(`Траси, де відомо менше ${FEW} стовпчиків`, few, 'Додайте ще, і кілометр визначатиметься точніше.')}`,
  });
}

// Усі сторінки як «шлях → вміст», щоб тест міг звірити їх із файлами на диску.
// Кілометри рахуються помітний час, тому в межах одного запуску будуємо один раз.
let built;
export const buildPages = () => (built ??= render());

async function render() {
  const read = async (name) => JSON.parse(await readFile(new URL(`data/${name}`, root), 'utf8'));
  const [{ roads }, { names }, { posts }, { roads: places }] = await Promise.all(['roads.json', 'catalog.json', 'posts.json', 'places.json'].map(read));
  const list = Object.keys(roads)
    .filter((ref) => ref[0] in CATEGORIES)
    .sort(byRef)
    .map((ref) => ({
      ref,
      name: names[ref] ?? '',
      places: withKm(places[ref] ?? [], roads[ref], posts.filter((p) => p.ref === ref)),
      kms: [...new Set(posts.filter((p) => p.ref === ref).map((p) => Math.round(p.km * 10) / 10))].sort((a, b) => a - b),
    }));
  const pages = new Map(list.map((road) => {
    // Сусіди за номером у межах одного класу трас (М, Н, Р, Т), а відгалуження посилається на головну трасу.
    const same = list.filter((r) => r.ref[0] === road.ref[0] && r.ref.length === road.ref.length);
    const at = same.indexOf(road);
    const parent = list.find((r) => road.ref.length > 4 && r.ref === road.ref.slice(0, 4));
    return [
      `roads/${slug(road.ref)}.html`,
      // У відгалуження номер довший на дві цифри: М-06-01 належить до М-06.
      roadPage(road, 'МНР'.includes(road.ref[0]) && road.ref.length === 4 ? list.filter((r) => r.ref.startsWith(`${road.ref}-`)) : [], { parent, prev: same[at - 1], next: same[at + 1] }),
    ];
  }));
  pages.set('roads/index.html', indexPage(list));
  pages.set('roads/contribute.html', contributePage(list));
  const urls = [`${SITE}/`, `${SITE}/privacy.html`, `${SITE}/roads/`, `${SITE}/roads/contribute.html`, ...list.map((r) => `${SITE}/roads/${slug(r.ref)}.html`)];
  pages.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `  <url><loc>${url}</loc></url>`).join('\n')}
</urlset>
`);
  return pages;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const pages = await buildPages();
  await mkdir(new URL('roads/', root), { recursive: true });
  // Прибираємо сторінки трас, яких у даних більше немає.
  for (const file of await readdir(new URL('roads/', root))) {
    if (file.endsWith('.html') && !pages.has(`roads/${file}`)) await unlink(new URL(`roads/${file}`, root));
  }
  for (const [path, content] of pages) await writeFile(new URL(path, root), content);
  console.log(`сторінок: ${pages.size - 1}`);
}
