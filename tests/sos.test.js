import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { href: 'https://trasa247.online/', search: '' };
globalThis.history = { state: null, replaceState() {} };
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };

const { sosText } = await import('../js/sos.js');
const { setLang } = await import('../js/i18n.js');

const NOW = 1_800_000_000_000;
const at = (more = {}) => ({ lat: 50.1, lon: 30.2, accuracy: 10, time: NOW, ref: 'М-06', km: 123.4, alternative: null, approx: null, ...more });

test('SOS: певний кілометр без застережень', () => {
  const text = sosText(at(), at(), NOW);
  assert.match(text, /^Траса М-06, 123\.4 км\. Координати: 50\.10000, 30\.20000\. Карта: \S+$/);
});

test('SOS: сумнів у кілометрі є в самому тексті', () => {
  assert.match(sosText(at({ approx: 'generated' }), null, NOW), /приблизно 123\.4 км \(.*сотні метрів\)/);
  assert.match(sosText(at({ approx: 'guessed' }), null, NOW), /орієнтовно 123\.4 км \(.*кілька кілометрів/);
  assert.match(sosText(at({ alternative: 118.2 }), null, NOW), /123\.4 або 118\.2 км \(напрямок відліку невідомий\)/);
  assert.match(sosText(at({ alternative: 118.2, approx: 'guessed' }), null, NOW), /орієнтовно 123\.4 або 118\.2 км/);
});

test('SOS: слабкий сигнал не стирає останнього точного місця', () => {
  const weak = at({ accuracy: 480, ref: null, km: null, lat: 50.2 });
  const text = sosText(weak, at({ time: NOW - 120000 }), NOW);
  assert.match(text, /^Координати: 50\.20000/);
  assert.match(text, /похибка координат близько 480 м/);
  assert.match(text, /Останнє точне місце \(2 хв тому\): Траса М-06, 123\.4 км\. Координати: 50\.10000/);
  assert.doesNotMatch(sosText(weak, at({ time: NOW - 3600000 }), NOW), /Останнє точне/, 'годинної давності вже не допоможе');
  assert.doesNotMatch(sosText(weak, null, NOW), /Останнє точне/);
});

test('SOS: старе місце підписане часом, без місця є порада', () => {
  assert.match(sosText(at({ time: NOW - 180000 }), null, NOW), /Місце визначене 3 хв тому\./);
  assert.match(sosText(null, null, NOW), /^Місце ще не визначене/);
});

test('SOS англійською', async () => {
  await setLang('en');
  assert.match(sosText(at({ ref: 'Н-18', alternative: 118.2 }), null, NOW), /^Road N-18 \(Н-18\), km 123\.4 or 118\.2 \(counting direction unknown\)\./);
  await setLang('uk');
});
