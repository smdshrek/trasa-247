// Задає пароль адміна. Пароль читається зі стандартного вводу (його вводять у set-password.sh):
//   node server/password.mjs пошта
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import worker from './worker.js';

export async function setPassword(db, env, address, password) {
  const email = String(address ?? '').trim().toLowerCase();
  if (!worker.isAdmin(env, email)) throw new Error('Цієї пошти немає в ADMIN_EMAIL.');
  if (password.length < 12 || password.length > 200) throw new Error('Пароль має бути від 12 до 200 символів.');
  const { salt, hash, iterations } = await worker.hashPassword(password);
  await db.prepare('INSERT INTO passwords (email, salt, hash, iterations) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(email) DO UPDATE SET salt = ?2, hash = ?3, iterations = ?4')
    .bind(email, salt, hash, iterations).run();
  // Після зміни пароля попередні входи в адмінку вже не діють.
  await db.prepare("DELETE FROM sessions WHERE scope = 'admin' AND user_id IN (SELECT id FROM users WHERE email = ?1)").bind(email).run();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const db = openDb(join(process.env.DATA_DIR ?? '/data', 'trasa247.db'));
  try {
    await setPassword(db, process.env, process.argv[2], readFileSync(0, 'utf8').replace(/\r?\n$/, ''));
    console.log('Пароль записано.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
