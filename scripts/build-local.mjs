// Завантажує місцеві дороги (О, С), яких немає в data/roads.json, у data/roads-local.json
// і дописує їхні назви в data/catalog.json. Запускати після build-roads.mjs.
// Запуск: node scripts/build-local.mjs [папка для проміжних відповідей]
import { byRef, ROUTES, request, download, buildLines, routeNames, writeData, readData, sorted } from './roads-lib.mjs';

const cacheDir = process.argv[2];
const main = (await readData('roads.json')).roads;

// Місцевих доріг тисячі, тому ділимо за кодом області в номері.
const part = (letters, code) => byRef(`(${letters})[^0-9;]{0,3}${code}[^;]*`);
const chunks = [
  ...['0[0-9]', '1[0-9]', '2[0-9]'].map((code) => part('О|O', code)),
  ...['0[0-4]', '0[5-9]', '1[0-4]', '1[5-9]', '2[0-9]'].map((code) => part('С|C', code)),
];

const ways = await download(chunks, cacheDir);
const { found, points } = buildLines(ways, (ref) => 'ОС'.includes(ref[0]) && !(ref in main));
if (!found.size) throw new Error('Сервер не повернув доріг, файл не змінено.');
const bytes = await writeData('roads-local.json', 'roads', sorted(found));

const names = routeNames(await request(ROUTES, cacheDir));
const catalog = (await readData('catalog.json')).names;
let added = 0;
for (const ref of found.keys()) {
  if (names[ref]) {
    catalog[ref] = names[ref];
    added++;
  }
}
await writeData('catalog.json', 'names', sorted(Object.entries(catalog)));

console.log(`Місцевих трас: ${found.size}, з назвою: ${added}, ліній: ${ways.length}, точок: ${points}, байтів: ${bytes}`);
