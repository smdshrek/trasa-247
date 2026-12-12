import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cacheName } from '../scripts/stamp-sw.mjs';

// Без нової назви версії встановлені застосунки не отримають змін.
test('версія кешу відповідає файлам', async () => {
  const worker = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const current = worker.match(/const CACHE = '([^']*)';/)[1];
  assert.equal(current, await cacheName(worker), 'запустіть node scripts/stamp-sw.mjs');
});
