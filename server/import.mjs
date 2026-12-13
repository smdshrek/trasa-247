// Переносить стовпчики з копії бази (кнопка «Завантажити копію бази» на /admin):
//   node server/import.mjs trasa247-baza.json /data/trasa247.db
// Можна запускати повторно: те, що вже є, не дублюється.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';

const STATUSES = ['pending', 'approved', 'rejected'];

export async function importPosts(db, posts) {
  const found = db.prepare('SELECT id FROM posts WHERE ref = ?1 AND km = ?2 AND lat = ?3 AND lon = ?4');
  const add = db.prepare('INSERT INTO posts (ref, km, lat, lon, status) VALUES (?1, ?2, ?3, ?4, ?5)');
  const count = { added: 0, known: 0, bad: 0 };
  for (const post of posts) {
    const { ref, km, lat, lon, status } = post ?? {};
    if (typeof ref !== 'string' || ![km, lat, lon].every(Number.isFinite) || !STATUSES.includes(status)) count.bad += 1;
    else if (await found.bind(ref, km, lat, lon).first()) count.known += 1;
    else {
      await add.bind(ref, km, lat, lon, status).run();
      count.added += 1;
    }
  }
  return count;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [source, target] = process.argv.slice(2);
  if (!source || !target) throw new Error('Вкажіть файл копії та файл бази.');
  const { posts } = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'));
  const db = openDb(target);
  const { added, known, bad } = await importPosts(db, posts);
  db.close();
  console.log(`Додано: ${added}, уже були: ${known}, пропущено зіпсованих: ${bad}.`);
}
