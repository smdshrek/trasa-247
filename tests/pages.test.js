import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { buildPages, slug } from '../scripts/build-pages.mjs';
import { readKmHash, readRoadHash, roadHash } from '../js/data.js';

const root = new URL('../', import.meta.url);

test('сторінки трас і карта сайту відповідають даним', async () => {
  const pages = await buildPages();
  const files = (await readdir(new URL('roads/', root))).filter((f) => f.endsWith('.html')).map((f) => `roads/${f}`);
  assert.deepEqual(files.sort(), [...pages.keys()].filter((p) => p.startsWith('roads/')).sort(), 'запустіть node scripts/build-pages.mjs');
  for (const [path, content] of pages) {
    const saved = (await readFile(new URL(path, root), 'utf8')).replaceAll('\r\n', '\n');
    assert.ok(saved === content, `${path} застарів: запустіть node scripts/build-pages.mjs`);
  }
});

test('усі посилання зі сторінок у застосунок і між собою дійсні', async () => {
  const pages = await buildPages();
  for (const [path, content] of pages) {
    for (const [, hash] of content.matchAll(/href="\.\.\/(#[^"]+)"/g)) {
      assert.ok(readKmHash(hash) || readRoadHash(hash), `${path}: ${hash}`);
    }
    for (const [, file] of content.matchAll(/href="([a-z0-9-]+\.html)"/g)) {
      assert.ok(pages.has(`roads/${file}`), `${path}: ${file}`);
    }
  }
});

test('посилання на всю трасу', () => {
  assert.equal(roadHash('М-06'), '#M-06');
  assert.equal(slug('Н-11'), 'h-11');
  for (const ref of ['М-06', 'Н-11', 'Р-40', 'Т-10-12', 'М-10-01']) assert.equal(readRoadHash(roadHash(ref)), ref);
  for (const other of ['', '#', '#signin=abc', '#signin-error=google', '#M-06/500', '#signin']) assert.equal(readRoadHash(other), null, other);
});
