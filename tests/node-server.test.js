import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as raw } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, openDb } from '../server/db.mjs';
import { serve } from '../server/http.mjs';
import { importPosts } from '../server/import.mjs';

const SITE = 'https://site.example';
const PUBLIC = 'https://api.site.example';
const post = { ref: 'М-06', km: 100, lat: 50.4, lon: 30.3 };

async function start(t, db, extra = {}) {
  const env = { DB: db, SALT: 'test', ADMIN_KEY: 'test-admin-key-0123456789', ALLOWED_ORIGIN: SITE, ...extra };
  const server = serve(env, PUBLIC);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  return `http://127.0.0.1:${server.address().port}`;
}

// fetch не дає надіслати GET із тілом чи довільний шлях, тому тут «сирий» запит.
const send = (base, options, body) => new Promise((done, fail) => {
  const call = raw(base, options, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => done({ status: response.statusCode, headers: response.headers, text }));
  });
  call.on('error', fail);
  call.end(body);
});

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trasa247-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('надісланий стовпчик зберігається у файлі й переживає перезапуск', async (t) => {
  // Теки ще немає: сервер має створити її сам.
  const file = join(folder(t), 'data', 'base.db');
  const db = openDb(file);
  const base = await start(t, db);
  const sent = await fetch(`${base}/posts`, { method: 'POST', headers: { origin: SITE }, body: JSON.stringify(post) });
  assert.equal(sent.status, 200);
  assert.equal(sent.headers.get('access-control-allow-origin'), SITE);
  db.close();
  const again = openDb(file);
  const { n } = await again.prepare("SELECT count(*) AS n FROM posts WHERE status = 'pending'").first();
  // Закриваємо тут: Windows не дасть прибрати теку з відкритою базою.
  again.close();
  assert.equal(n, 1);
});

test('чужий сайт, завелике тіло й дивні запити не проходять і не валять сервер', async (t) => {
  const db = openDb();
  const base = await start(t, db);
  assert.equal((await fetch(`${base}/config`, { headers: { origin: 'https://other.example' } })).status, 403);
  assert.equal((await send(base, { method: 'POST', path: '/reports' }, 'x'.repeat(70 * 1024))).status, 413);
  // Стовпчик може нести фото, тож його межа більша, але теж є.
  assert.equal((await send(base, { method: 'POST', path: '/posts' }, 'x'.repeat(800 * 1024))).status, 413);
  assert.ok((await send(base, { method: 'GET', path: '/posts', headers: { 'content-length': '2' } }, '{}')).status < 500);
  assert.equal((await send(base, { method: 'TRACE', path: '/posts' })).status, 400);
  assert.equal((await send(base, { method: 'GET', path: '//other.example/admin' })).status, 404);
  assert.equal((await send(base, { method: 'GET', path: '/health' })).text, 'ok');
  assert.equal((await fetch(`${base}/config`, { headers: { origin: SITE } })).status, 200);
});

test('повернення з Google ведеться на зовнішню адресу сервера', async (t) => {
  const base = await start(t, openDb(), { APP_URL: `${SITE}/`, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', ADMIN_EMAIL: 'owner@example.com' });
  const response = await fetch(`${base}/auth/start?to=app&c=${'a'.repeat(43)}`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(new URL(response.headers.get('location')).searchParams.get('redirect_uri'), `${PUBLIC}/auth/callback`);
});

test('імпорт копії переносить стовпчики і не дублює їх удруге', async () => {
  const db = openDb();
  const copy = [{ id: 7, ...post, status: 'approved' }, { id: 8, ...post, km: 101, status: 'rejected' }, { ref: 'М-06', status: 'approved' }];
  assert.deepEqual(await importPosts(db, copy), { added: 2, known: 0, bad: 1 });
  assert.deepEqual(await importPosts(db, copy), { added: 0, known: 2, bad: 1 });
  assert.equal((await db.prepare("SELECT status FROM posts WHERE km = 101").first()).status, 'rejected');
});

test('щоденна копія відкривається, а старі прибираються', async (t) => {
  const dir = folder(t);
  const db = openDb();
  await importPosts(db, [{ ...post, status: 'approved' }]);
  writeFileSync(join(dir, 'notes.txt'), 'чужий файл');
  let file;
  for (let day = 1; day <= 4; day += 1) file = backup(db, dir, 2, new Date(Date.UTC(2027, 0, day)));
  // Друга копія за той самий день замінює першу.
  backup(db, dir, 2, new Date(Date.UTC(2027, 0, 4)));
  assert.deepEqual(readdirSync(dir).sort(), ['notes.txt', 'trasa247-2027-01-03.db', 'trasa247-2027-01-04.db']);
  const copy = openDb(file);
  assert.equal((await copy.prepare('SELECT count(*) AS n FROM posts').first()).n, 1);
  copy.close();
});
