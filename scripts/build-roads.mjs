// Завантажує геометрію всіх доріг державного значення (М, Н, Р, Т) та місцевих, на яких є стовпчики,
// у data/roads.json, а назви трас у data/catalog.json.
// Запуск: node scripts/build-roads.mjs [папка для проміжних відповідей]
import { byRef, ROUTES, request, download, buildLines, routeNames, writeData, readData, sorted } from './roads-lib.mjs';

const cacheDir = process.argv[2];
const { posts } = await readData('posts.json');
const local = [...new Set(posts.map((p) => p.ref).filter((ref) => ref && 'ОС'.includes(ref[0])))].sort();

// В OSM той самий номер пишуть по-різному: «О-04-07-01», «О040701», латиницею. Ловимо всі варіанти.
const LATIN = { М: 'M', Н: 'H', Р: 'P', Т: 'T', О: 'O', С: 'C' };
const pattern = (ref) => {
  const [letter, ...numbers] = ref.split('-');
  return `(${letter}|${LATIN[letter]})[^0-9;]{0,3}${numbers.map((n) => n.replace(/^0/, '0?')).join('[^0-9;]{0,3}')}`;
};

// Один запит на все завеликий для сервера, тому ділимо: за категоріями, а Т ще й за областями.
const chunks = [
  // З відгалуженнями на кшталт М-10-01.
  byRef('(М|M)[^0-9;]{0,3}[0-9]{1,2}([^0-9;]{1,3}[0-9]{2})?'),
  byRef('(Н|H)[^0-9;]{0,3}[0-9]{1,2}([^0-9;]{1,3}[0-9]{2})?'),
  byRef('(Р|P)[^0-9;]{0,3}[0-9]{1,2}([^0-9;]{1,3}[0-9]{2})?'),
  ...['0', '1', '2'].map((d) => byRef(`(Т|T)[^0-9;]{0,3}${d}[0-9][^0-9;]{0,3}[0-9]{2}`)),
];
for (let i = 0; i < local.length; i += 22) chunks.push(byRef(local.slice(i, i + 22).map(pattern).join('|')));

const ways = await download(chunks, cacheDir);
const relations = await request(ROUTES, cacheDir);
console.log(`Маршрутів із назвами: ${relations.length}`);

// Беремо всі державні дороги та ті місцеві, на яких є стовпчики.
const { found, points } = buildLines(ways, (ref) => 'МНРТ'.includes(ref[0]) || local.includes(ref));
if (!found.size) throw new Error('Сервер не повернув доріг, файл не змінено.');

const names = routeNames(relations);
const catalog = sorted(found.keys().map((ref) => [ref])).flatMap(([ref]) => (names[ref] ? [[ref, names[ref]]] : []));
const bytes = await writeData('roads.json', 'roads', sorted(found));
await writeData('catalog.json', 'names', catalog);

console.log(`Трас: ${found.size}, з назвою: ${catalog.length}, ліній: ${ways.length}, точок: ${points}, байтів: ${bytes}`);
const missing = [...new Set(posts.map((p) => p.ref).filter(Boolean))].filter((ref) => !found.has(ref));
if (missing.length) console.log(`Стовпчики є, а геометрії немає: ${missing.join(', ')}`);
