import test from 'node:test';
import assert from 'node:assert/strict';
import { isOldCopy } from '../js/moved.js';

test('повідомлення про переїзд бачать лише на старій копії', () => {
  assert.ok(isOldCopy('smdshrek.github.io'));
  assert.ok(!isOldCopy('trasa247.online'));
  assert.ok(!isOldCopy('localhost'));
});
