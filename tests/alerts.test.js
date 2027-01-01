import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlerts } from '../js/alerts.js';
import { category } from '../js/prefs.js';

// Камера на 50.01° пн. ш., діє для тих, хто їде на північ. 0.001° широти це близько 111 м.
const camera = { t: 'cam', lat: 50.01, lon: 30, b: [0], r: ['М-06'], v: 50 };
const at = (lat, extra = {}) => ({ position: { lat, lon: 30 }, accuracy: 10, speed: 25, heading: 0, refs: ['М-06'], ...extra });
const first = (input, object = camera) => createAlerts()(input, [object]);

test('попереджає один раз і тримає, доки камера не позаду', () => {
  const check = createAlerts();
  assert.equal(check(at(50.004), [camera]), null); // 670 м, а поріг при 90 км/год 500 м
  assert.equal(check(at(50.006), [camera]).fresh, true);
  const next = check(at(50.008), [camera]);
  assert.equal(next.fresh, false);
  assert.ok(next.metres > 200 && next.metres < 250);
  assert.equal(check(at(50.011), [camera]), null);
  // Відійшли далі кілометра: про неї можна сказати знову.
  check(at(49.99), [camera]);
  assert.equal(check(at(50.006), [camera]).fresh, true);
});

test('мовчить для зустрічних, паралельної траси, збоку, на стоянці й зі слабким GPS', () => {
  assert.equal(first(at(50.006, { heading: 180 })), null);
  assert.equal(first(at(50.006, { refs: ['Т-10-01'] })), null);
  assert.equal(first({ ...at(50.006), position: { lat: 50.006, lon: 30.004 } }), null);
  assert.equal(first(at(50.006, { heading: 90 })), null);
  assert.equal(first(at(50.009, { speed: 1 })), null);
  assert.equal(first(at(50.009, { accuracy: 80 })), null);
  assert.equal(first(at(50.009), { ...camera, t: 'unknown' }), null);
  assert.ok(first(at(50.006, { refs: [] })), 'номер траси невідомий: не заважає');
});

test('відстань залежить від швидкості, для переїзду своя', () => {
  assert.equal(first(at(50.005)), null); // 556 м при 90 км/год
  assert.ok(first(at(50.005, { speed: 33 })));
  const rail = { ...camera, t: 'rail', b: [60], r: [] };
  assert.equal(first(at(50.006), rail), null); // 445 м, переїзд не далі 400
  assert.ok(first(at(50.0068), rail), 'переїзд допускає вигин дороги до 75°');
});

test('знак водія без напрямку попереджає з обох боків, з напрямком лише свій', () => {
  const sign = { t: 'sign', lat: 50.01, lon: 30, b: null, r: [], code: '1.1' };
  assert.ok(first(at(50.0075), sign));
  assert.ok(first(at(50.0125, { heading: 180 }), sign));
  assert.equal(first(at(50.0125, { heading: 180 }), { ...sign, b: [0] }), null);
});

test('заправка поступається камері й не заступає її', () => {
  const fuel = { t: 'fuel', lat: 50.008, lon: 30, b: null, r: [] };
  const check = createAlerts();
  assert.equal(check(at(50.0045), [fuel, camera]).object.t, 'fuel');
  assert.equal(check(at(50.006), [fuel, camera]).object.t, 'cam');
  assert.equal(check.course(), 0);
});

test('без курсу від телефону рахує його з переміщення', () => {
  const check = createAlerts();
  const blind = (lat) => at(lat, { heading: null });
  assert.equal(check(blind(50.0057), [camera]), null);
  assert.equal(check(blind(50.006), [camera]).fresh, true);
});

test('вид попередження за номером знака', () => {
  const kinds = ['3.29-050', '1.1', '2.2', '3.21', '5.38.1', '5.49'].map((code) => category({ t: 'sign', code }));
  assert.deepEqual(kinds, ['speed', 'danger', 'danger', 'ban', 'walk', 'town']);
  assert.equal(category({ t: 'cam' }), 'cam');
});
