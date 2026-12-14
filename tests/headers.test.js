import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SHARED_API } from '../js/config.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const policy = async () => {
  const csp = (await read('server/web.Caddyfile')).match(/Content-Security-Policy "([^"]+)"/)[1];
  return Object.fromEntries(csp.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
};

// Заборонену правилами адресу браузер мовчки блокує, тому звіряємо їх із кодом.
test('правила безпеки пускають сервер бази й карту', async () => {
  const csp = await policy();
  assert.ok(csp['connect-src'].includes(new URL(SHARED_API).origin), 'додайте SHARED_API у connect-src');
  const app = await read('js/app.js');
  for (const [, host] of app.matchAll(/(https:\/\/[^/'"`{]+)\/\{z\}/g)) {
    assert.ok(csp['img-src'].includes(host) && csp['connect-src'].includes(host), host);
  }
  assert.match(app, /tile\.openstreetmap\.org\/\{z\}/);
});

test('на головній сторінці немає вбудованих скриптів, які правила заблокували б', async () => {
  assert.deepEqual((await policy())['script-src'], ["'self'"]);
  const page = await read('index.html');
  assert.equal(page.match(/<script(?![^>]*\ssrc=)[^>]*>|\son[a-z]+="/g), null);
});
