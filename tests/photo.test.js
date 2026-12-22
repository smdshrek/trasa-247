// Фото стовпчика: розмір, ступені якості й доля фото за відповіддю сервера; ярлики з іконки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitSize, dataUrlBytes, shrink, photoFate, STEPS, TARGET_BYTES, PHOTO_NOTES } from '../js/photo.js';
import { readShortcut } from '../js/shortcut.js';

test('довша сторона не більша за 1280, менше фото не збільшується', () => {
  assert.deepEqual(fitSize(4000, 3000), { width: 1280, height: 960 });
  assert.deepEqual(fitSize(3000, 4000), { width: 960, height: 1280 });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitSize(10000, 10), { width: 1280, height: 1 });
  assert.deepEqual(fitSize(4000, 3000, 640), { width: 640, height: 480 });
});

test('розмір base64 рахується після декодування', () => {
  const bytes = (n) => 'data:image/jpeg;base64,' + Buffer.alloc(n, 7).toString('base64');
  for (const n of [1, 2, 3, 4, 1000, 300 * 1024]) assert.equal(dataUrlBytes(bytes(n)), n, String(n));
  assert.equal(dataUrlBytes(Buffer.alloc(5).toString('base64')), 5, 'і без префікса');
});

// Вигаданий кодувальник: розмір залежить від сторони й якості.
const fake = (sizeOf) => {
  const asked = [];
  const encode = async (side, quality) => {
    asked.push([side, quality]);
    return 'data:image/jpeg;base64,' + Buffer.alloc(sizeOf(side, quality)).toString('base64');
  };
  return { asked, encode };
};

test('перший ступінь, що вліз у 300 КБ, і далі не пробуємо', async () => {
  const { asked, encode } = fake(() => 100 * 1024);
  const url = await shrink(encode);
  assert.equal(dataUrlBytes(url), 100 * 1024);
  assert.deepEqual(asked, [[1280, 0.8]]);
});

test('спершу знижується якість, потім розмір', async () => {
  const { asked, encode } = fake((side, quality) => Math.round(side * side * quality * 0.35));
  const url = await shrink(encode);
  assert.ok(dataUrlBytes(url) <= TARGET_BYTES);
  assert.deepEqual(asked, [[1280, 0.8], [1280, 0.7], [1280, 0.6], [1024, 0.6]]);
  assert.ok(STEPS.every(([side], i) => i === 0 || side <= STEPS[i - 1][0]), 'розмір лише зменшується');
});

test('якщо не влізло навіть найменше або кодувати не вдалося, фото немає', async () => {
  assert.equal(await shrink(fake(() => TARGET_BYTES + 1).encode), null);
  let calls = 0;
  assert.equal(await shrink(async () => (calls++, null)), null);
  assert.equal(calls, 1);
});

test('доля фото за відповіддю сервера', () => {
  for (const fate of ['saved', 'limit', 'known', 'off']) assert.equal(photoFate({ ok: true, photo: fate }), fate);
  // Сервер, що поля photo не знає, фото не зберіг.
  assert.equal(photoFate({ ok: true }), 'off');
  assert.equal(photoFate({ ok: true, photo: '<script>' }), 'off');
  assert.equal(photoFate(null), 'off');
  for (const fate of ['saved', 'limit', 'known', 'off', 'bad', 'lost', 'dropped']) assert.ok(PHOTO_NOTES[fate], fate);
});

test('ярлик з іконки: відома дія, адреса без go, решта адреси на місці', () => {
  const base = 'https://trasa247.online/';
  assert.deepEqual(readShortcut(`${base}?go=locate`), { button: 'locate', clean: '/' });
  assert.deepEqual(readShortcut(`${base}?go=drive`), { button: 'drive', clean: '/' });
  assert.deepEqual(readShortcut(`${base}?go=post`), { button: 'at-post', clean: '/' });
  assert.deepEqual(readShortcut(`${base}?go=gaps`), { button: 'gaps-open', clean: '/' });
  assert.deepEqual(readShortcut(`${base}?x=1&go=drive#M-03/26`), { button: 'drive', clean: '/?x=1#M-03/26' });
  assert.deepEqual(readShortcut(`${base}?go=toString`), { button: null, clean: '/' });
  assert.deepEqual(readShortcut(`${base}?go=`), { button: null, clean: '/' });
  assert.deepEqual(readShortcut(base), { button: null, clean: null });
});
