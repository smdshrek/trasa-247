// Той самий сервер на своєму комп'ютері, для перевірки: node server/local.mjs
// База живе в пам'яті й зникає після зупинки.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import worker from './worker.js';

// Частина інтерфейсу D1, якою користується worker.js.
export function localDb() {
  const db = new DatabaseSync(':memory:');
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
  return { prepare };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = { DB: localDb(), SALT: 'local', ADMIN_KEY: 'local-test-admin-key', ALLOWED_ORIGIN: 'http://localhost:8247,http://127.0.0.1:8247' };
  // Вхід через Google локально працює, лише якщо задати ці змінні середовища.
  Object.assign(env, { APP_URL: 'http://localhost:8247/' });
  for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ADMIN_EMAIL']) env[name] = process.env[name];
  createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
      method: incoming.method,
      headers: incoming.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  }).listen(8248, '127.0.0.1', () => console.log('http://127.0.0.1:8248, ключ власника: local-test-admin-key'));
}
