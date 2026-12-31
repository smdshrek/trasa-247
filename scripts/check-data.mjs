// Запобіжник щомісячного оновлення: публічний сервер OpenStreetMap може віддати лише частину
// даних, а самі дані там хтось може стерти. Порівнює нові файли з тими, що в останньому коміті.
// Запуск після оновлення даних: node scripts/check-data.mjs
import { execFileSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);

// Що рахуємо і яка частка попередньої кількості мусить лишитися.
export const MEASURES = {
  'населених пунктів для знаків': ['settlements.json', (d) => d.places.length, 0.9],
  'камер швидкості': ['objects.json', (d) => d.objects.filter((o) => o.t === 'cam').length, 0.9],
  'залізничних переїздів': ['objects.json', (d) => d.objects.filter((o) => o.t === 'rail').length, 0.9],
  'заправок': ['fuel.json', (d) => d.stations.length, 0.9],
  'стовпчиків': ['posts.json', (d) => d.posts.length, 0.9],
  'стовпчиків із номером траси': ['posts.json', (d) => d.posts.filter((p) => p.ref).length, 0.9],
  'доріг державного значення': ['roads.json', (d) => Object.keys(d.roads).length, 0.95],
  'чисел у лініях державних доріг': ['roads.json', (d) => Object.values(d.roads).flat(2).length, 0.9],
  'місцевих доріг': ['roads-local.json', (d) => Object.keys(d.roads).length, 0.95],
  'чисел у лініях місцевих доріг': ['roads-local.json', (d) => Object.values(d.roads).flat(2).length, 0.9],
  'назв трас': ['catalog.json', (d) => Object.keys(d.names).length, 0.95],
  'трас із населеними пунктами': ['places.json', (d) => Object.keys(d.roads).length, 0.95],
  'трас із початком відліку': ['guess.json', (d) => Object.keys(d.roads).length, 0.9],
  'населених пунктів уздовж трас': ['places.json', (d) => Object.values(d.roads).flat().length, 0.9],
};

// before та after: «назва файлу → вміст». Повертає перелік того, що підозріло поменшало.
export function shrunk(before, after) {
  return Object.entries(MEASURES).flatMap(([what, [file, count, share]]) => {
    const was = count(before[file]);
    const now = count(after[file]);
    return now < was * share ? [`${what}: було ${was}, стало ${now}`] : [];
  });
}

// Дата завантаження міняється щоразу, тому сама вона зміною не є.
export const changed = (before, after) =>
  Object.keys(before).some((file) => JSON.stringify({ ...before[file], date: 0 }) !== JSON.stringify({ ...after[file], date: 0 }));

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const before = {};
  const after = {};
  for (const file of new Set(Object.values(MEASURES).map(([file]) => file))) {
    before[file] = JSON.parse(execFileSync('git', ['show', `HEAD:data/${file}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
    after[file] = JSON.parse(await readFile(new URL(`data/${file}`, root), 'utf8'));
  }
  for (const [what, [file, count]] of Object.entries(MEASURES)) console.log(`${what}: ${count(before[file])} → ${count(after[file])}`);
  const problems = shrunk(before, after);
  if (problems.length) {
    console.error(`Дані підозріло поменшали, нічого не публікуємо:\n${problems.join('\n')}`);
    process.exit(1);
  }
  const result = changed(before, after);
  console.log(result ? 'Є зміни.' : 'Змін немає.');
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${result}\n`);
}
