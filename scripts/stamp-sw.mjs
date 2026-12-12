// Записує в sw.js назву версії кешу, пораховану з вмісту файлів застосунку.
// Запуск після будь-якої зміни цих файлів: node scripts/stamp-sw.mjs
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);

export async function cacheName(worker) {
  const list = worker.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  const files = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== './').sort();
  const hash = createHash('sha256');
  for (const file of files) {
    // Git у Windows міняє кінці рядків, тому зводимо їх до одного вигляду.
    const text = await readFile(new URL(file, root), 'utf8');
    hash.update(file).update(text.replaceAll('\r\n', '\n'));
  }
  return `trasa247-${hash.digest('hex').slice(0, 10)}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const path = new URL('sw.js', root);
  const worker = await readFile(path, 'utf8');
  const name = await cacheName(worker);
  await writeFile(path, worker.replace(/const CACHE = '[^']*';/, `const CACHE = '${name}';`));
  console.log(name);
}
