// Той самий сервер на своєму комп'ютері, для перевірки: node server/local.mjs
// База живе в пам'яті й зникає після зупинки.
import { pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import { serve } from './http.mjs';

export const localDb = () => openDb(':memory:');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = { DB: localDb(), SALT: 'local', ADMIN_KEY: 'local-test-admin-key', ALLOWED_ORIGIN: 'http://localhost:8247,http://127.0.0.1:8247' };
  // Вхід через Google локально працює, лише якщо задати ці змінні середовища.
  Object.assign(env, { APP_URL: 'http://localhost:8247/' });
  for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ADMIN_EMAIL']) env[name] = process.env[name];
  serve(env).listen(8248, '127.0.0.1', () => console.log('http://127.0.0.1:8248, ключ власника: local-test-admin-key'));
}
