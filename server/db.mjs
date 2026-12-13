// SQLite замість D1 на власному сервері: лише та частина інтерфейсу, якою користується worker.js.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // WAL: копія й читання не блокують запис; чекаємо, якщо базу зайняв імпорт.
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  const prepare = (sql, values = []) => ({
    bind: (...args) => prepare(sql, args),
    all: async () => ({ results: db.prepare(sql).all(...values).map((row) => ({ ...row })) }),
    first: async () => {
      const row = db.prepare(sql).get(...values);
      return row ? { ...row } : null;
    },
    run: async () => db.prepare(sql).run(...values),
  });
  return { prepare, exec: (sql) => db.exec(sql), close: () => db.close() };
}

const BACKUP = /^trasa247-\d{4}-\d\d-\d\d\.db$/;

// Одна копія на день; старші за останні keep прибираємо.
export function backup(db, dir, keep = 14, date = new Date()) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `trasa247-${date.toISOString().slice(0, 10)}.db`);
  // Спершу в тимчасовий файл: перервана копія не замінить добру.
  const partial = `${file}.part`;
  rmSync(partial, { force: true });
  db.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
  renameSync(partial, file);
  for (const old of readdirSync(dir).filter((name) => BACKUP.test(name)).sort().slice(0, -keep)) rmSync(join(dir, old));
  return file;
}
