// Спільна база на власному сервері: node server/main.mjs (запускає server/compose.yaml).
import { join } from 'node:path';
import { backup, openDb } from './db.mjs';
import { serve } from './http.mjs';
import { maybeDigest } from './digest.mjs';
import { makeNotifier } from './notify.mjs';
import { purgeErrors } from './errors.js';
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

// Сповіщення адмінам у Telegram: вмикаються, лише коли задані і ключ бота, і чат.
const notify = makeNotifier({ token: process.env.TELEGRAM_BOT_TOKEN, chats: process.env.TELEGRAM_CHAT_ID, base: new URL(process.env.PUBLIC_URL).origin });
if (notify) env.notify = notify;

const save = async () => {
  try {
    // Спершу прибираємо прострочену статистику, щоб вона не потрапила в нову копію.
    await purge(env);
    await purgeErrors(env);
    backup(db, join(DATA, 'backups'));
  } catch (error) {
    console.error('Копія бази не вдалася:', error.message);
    notify?.(`⚠️ Копія бази не вдалася: ${error.message}`.slice(0, 300), { key: 'backup', every: 6 * 3600 * 1000 });
  }
};
save();
setInterval(save, 6 * 3600 * 1000).unref();

const daily = async () => {
  try {
    if (notify) await maybeDigest(env, notify);
  } catch (error) {
    console.error('Зведення не вдалося:', error.message);
  }
};
daily();
setInterval(daily, 10 * 60 * 1000).unref();

const server = serve(env, process.env.PUBLIC_URL);
server.listen(Number(process.env.PORT ?? 8080), () => {
  console.log(notify ? 'Спільна база слухає, сповіщення Telegram увімкнені.' : 'Спільна база слухає.');
  // Перезапуск після викладки теж корисно бачити, але не частіше ніж раз на 5 хвилин.
  notify?.('🟢 Сервер запущено (після оновлення чи перезапуску).', { key: 'start', every: 5 * 60 * 1000 });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(async () => {
      // Встигаємо надіслати те, що вже в черзі, але не чекаємо довше кількох секунд.
      if (notify) await Promise.race([notify.flush(), new Promise((done) => setTimeout(done, 3000))]);
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
