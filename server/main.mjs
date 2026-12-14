// Спільна база на власному сервері: node server/main.mjs (запускає server/compose.yaml).
import { join } from 'node:path';
import { backup, openDb } from './db.mjs';
import { serve } from './http.mjs';
import { purge } from './visits.js';

const DATA = process.env.DATA_DIR ?? '/data';
for (const name of ['SALT', 'PUBLIC_URL', 'ALLOWED_ORIGIN']) {
  if (!process.env[name]) throw new Error(`Не задана змінна ${name}.`);
}

// Копії містять пошти користувачів: читати їх може лише власник файлів.
process.umask(0o077);
const db = openDb(join(DATA, 'trasa247.db'));
const env = { DB: db };
for (const name of ['SALT', 'ADMIN_KEY', 'ALLOWED_ORIGIN', 'APP_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ADMIN_EMAIL']) env[name] = process.env[name];

const save = async () => {
  try {
    // Спершу прибираємо прострочену статистику, щоб вона не потрапила в нову копію.
    await purge(env);
    backup(db, join(DATA, 'backups'));
  } catch (error) {
    console.error('Копія бази не вдалася:', error.message);
  }
};
save();
setInterval(save, 6 * 3600 * 1000).unref();

const server = serve(env, process.env.PUBLIC_URL);
server.listen(Number(process.env.PORT ?? 8080), () => console.log('Спільна база слухає.'));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
