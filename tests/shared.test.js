import test from 'node:test';
import assert from 'node:assert/strict';

// Адресу сервера клієнт бере з налаштування, яке читає під час імпорту.
globalThis.location = { hostname: 'localhost' };
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'http://server.test' }, configurable: true });
const calls = [];
let answer;
globalThis.fetch = async (url) => {
  calls.push(url);
  return answer();
};
const { loadKm, loadNear, sharedPosts } = await import('../js/shared.js');

test('приймаються лише справжні номери трас, а після невдачі сервер не засипають', async () => {
  answer = () => Response.json({ posts: [{ ref: 'М-06', km: 1, lat: 48, lon: 22 }, { ref: '<img src=x>', km: 2, lat: 48, lon: 22 }] });
  await loadNear({ lat: 48.4546, lon: 22.694 }, 'М-06');
  assert.deepEqual(sharedPosts().map((p) => p.ref), ['М-06']);
  assert.match(calls[0], /lat=48\.5&lon=22\.7&/);

  answer = () => new Response('', { status: 429 });
  await loadKm('М-06', 100);
  await loadKm('М-06', 200);
  await loadKm('М-06', 300);
  assert.equal(calls.length, 2);
});
