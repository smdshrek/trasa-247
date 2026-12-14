import test from 'node:test';
import assert from 'node:assert/strict';
import { isApple, installWay } from '../js/install.js';

test('iPhone та iPad розпізнаються, інші пристрої ні', () => {
  assert.ok(isApple({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }));
  assert.ok(isApple({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }));
  assert.ok(!isApple({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 }));
  assert.ok(!isApple({ userAgent: 'Mozilla/5.0 (Linux; Android 15)', platform: 'Linux armv8l', maxTouchPoints: 5 }));
});

test('кнопку встановлення показуємо лише там, де вона спрацює', () => {
  assert.equal(installWay({ installed: true, prompt: {}, apple: true }), 'none');
  assert.equal(installWay({ installed: false, prompt: {}, apple: false }), 'prompt');
  assert.equal(installWay({ installed: false, prompt: null, apple: true }), 'steps');
  assert.equal(installWay({ installed: false, prompt: null, apple: false }), 'none');
});
