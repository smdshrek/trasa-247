import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { stamp } from '../scripts/stamp-sw.mjs';

const source = async () => (await readFile(new URL('../sw.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');

// Без нової назви версії встановлені застосунки не отримають змін.
test('версія кешу й відбитки даних відповідають файлам', async () => {
  const worker = await source();
  assert.ok(worker === await stamp(worker), 'запустіть node scripts/stamp-sw.mjs');
});

// Запускає sw.js із вигаданими сховищем і мережею. stored переживає зміну версії, як на телефоні.
function load(code, stored, asked) {
  const href = (key) => new URL(key.url ?? key, 'https://trasa247.online/').href;
  const open = async (name) => {
    if (!stored.has(name)) stored.set(name, new Map());
    const files = stored.get(name);
    return {
      match: async (key) => files.get(href(key)),
      put: async (key, value) => void files.set(href(key), value),
      addAll: async (requests) => requests.forEach((r) => files.set(href(r), `shell ${r.url}`)),
      keys: async () => [...files.keys()].map((url) => ({ url })),
      delete: async (key) => files.delete(href(key)),
    };
  };
  const handlers = {};
  const context = {
    URL,
    Request: class {
      constructor(url) {
        this.url = String(url);
      }
    },
    caches: { open, keys: async () => [...stored.keys()], delete: async (name) => stored.delete(name) },
    fetch: async (request) => {
      const path = new URL(href(request)).pathname.slice(1);
      asked.push(path);
      return { ok: true, path, clone() { return this; } };
    },
    self: { location: new URL('https://trasa247.online/sw.js'), addEventListener: (type, run) => (handlers[type] = run) },
  };
  vm.runInNewContext(code, context);
  const fire = async (type, request) => {
    let result;
    handlers[type]({ request, waitUntil: (p) => (result = p), respondWith: (p) => (result = p) });
    return await result;
  };
  return fire;
}

test('нова версія застосунку не качає дані, які не змінилися', async () => {
  const first = await source();
  const stored = new Map();
  const asked = [];
  const run = async (code) => {
    const fire = load(code, stored, asked);
    await fire('install');
    await fire('activate');
    return fire;
  };

  await run(first);
  assert.deepEqual(asked.splice(0).sort(), ['data/catalog.json', 'data/fuel.json', 'data/guess.json', 'data/objects.json', 'data/places.json', 'data/posts.json', 'data/roads-local.json', 'data/roads.json', 'data/signs.json']);

  const fire = await run(first.replace(/const CACHE = '[^']*';/, "const CACHE = 'trasa247-next';"));
  assert.deepEqual(asked, [], 'зміна коду не повинна качати дані');
  assert.deepEqual([...stored.keys()].sort(), ['trasa247-next', 'trasa247data']);
  const answer = await fire('fetch', { method: 'GET', url: 'https://trasa247.online/data/roads.json' });
  assert.equal(answer.path, 'data/roads.json');
  assert.deepEqual(asked, [], 'дані мають братися зі сховища');

  await run(first.replace(/'data\/roads\.json': '[^']*'/, "'data/roads.json': 'new'"));
  assert.deepEqual(asked, ['data/roads.json']);
  assert.equal([...stored.get('trasa247data').keys()].filter((url) => url.includes('roads.json?')).length, 1);
});
