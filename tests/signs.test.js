import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { nearestPlace } from '../js/signs.js';

test('назва береться від пункту з урахуванням його розміру', () => {
  const places = [[50, 30, 'Місто', 3], [50.05, 30, 'Село', 1]];
  assert.equal(nearestPlace(places, { lat: 50.045, lon: 30 }), 'Село');
  // До села ближче, але воно мале: на такій відстані це ще знак міста.
  assert.equal(nearestPlace(places, { lat: 50.028, lon: 30 }), 'Місто');
  assert.equal(nearestPlace(places, { lat: 50.5, lon: 30 }), '');
});

test('кожен знак каталогу має безпечну картинку, а кожна картинка є в каталозі', async () => {
  const root = new URL('../', import.meta.url);
  const { signs } = JSON.parse(await readFile(new URL('data/signs.json', root), 'utf8'));
  const files = (await readdir(new URL('signs/', root))).filter((f) => f.endsWith('.svg'));
  assert.ok(signs.length > 250);
  assert.deepEqual(files.map((f) => f.slice(0, -4)).sort(), signs.map(([code]) => code).sort());
  for (const [code, name] of signs) {
    assert.match(code, /^[1-7](\.\d{1,2}){1,3}(-\d{1,3})?$/);
    assert.ok(name.length > 2, code);
    const svg = await readFile(new URL(`signs/${code}.svg`, root), 'utf8');
    assert.doesNotMatch(svg, /<script|<foreignObject|\son\w+\s*=|(href|src)\s*=\s*["'](https?:|\/\/|javascript:)/i, code);
  }
});
