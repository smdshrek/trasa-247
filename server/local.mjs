// Той самий сервер на своєму комп'ютері, для перевірки: node server/local.mjs
// База живе в пам'яті й зникає після зупинки.
import { pathToFileURL } from 'node:url';
import { openDb } from './db.mjs';
import { serve } from './http.mjs';
import { setPassword } from './password.mjs';

export const localDb = () => openDb(':memory:');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = { DB: localDb(), SALT: 'local', ALLOWED_ORIGIN: 'http://localhost:8247,http://127.0.0.1:8247', APP_URL: 'http://localhost:8247/' };
  // Вхід через Google локально працює, лише якщо задати ці змінні середовища.
  for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) env[name] = process.env[name];
  env.ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
  await setPassword(env.DB, env, env.ADMIN_EMAIL.split(',')[0], 'local-test-password');
  serve(env).listen(8248, '127.0.0.1', () => console.log('http://127.0.0.1:8248/admin, пошта admin@example.com, пароль local-test-password'));
}
