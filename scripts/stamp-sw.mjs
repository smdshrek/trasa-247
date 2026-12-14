// Записує в sw.js назву версії кешу, пораховану з вмісту файлів застосунку.
// Запуск після будь-якої зміни цих файлів: node scripts/stamp-sw.mjs
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);

// Git у Windows міняє кінці рядків, тому зводимо їх до одного вигляду.
const content = async (file) => (await readFile(new URL(file, root), 'utf8')).replaceAll('\r\n', '\n');
const short = (hash) => hash.digest('hex').slice(0, 10);

// Повертає sw.js із відбитками файлів даних і назвою версії, порахованими заново.
export async function stamp(worker) {
  let text = worker.replaceAll('\r\n', '\n');
  for (const [, file] of text.match(/const DATA = \{([\s\S]*?)\};/)[1].matchAll(/'([^']+)':/g)) {
    const hash = short(createHash('sha256').update(await content(file)));
    text = text.replace(new RegExp(`'${file}': '[^']*'`), `'${file}': '${hash}'`);
  }
  const list = text.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  const files = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== './').sort();
  const version = createHash('sha256').update(text.match(/const DATA = \{[\s\S]*?\};/)[0]);
  for (const file of files) version.update(file).update(await content(file));
  return text.replace(/const CACHE = '[^']*';/, `const CACHE = 'trasa247-${short(version)}';`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const path = new URL('sw.js', root);
  const worker = await readFile(path, 'utf8');
  const next = await stamp(worker);
  await writeFile(path, worker.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next);
  console.log(next.match(/const CACHE = '([^']*)';/)[1]);
}
