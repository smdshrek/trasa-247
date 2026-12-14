import test from 'node:test';
import assert from 'node:assert/strict';
import { kmHash, readKmHash, mapUrl } from '../js/data.js';

test('посилання на кілометр пишеться латиницею й читається назад', () => {
  assert.equal(kmHash('М-06', 500), '#M-06/500');
  assert.equal(kmHash('Т-10-12', 7.34), '#T-10-12/7.3');
  for (const [ref, km] of [['М-06', 500.3], ['Н-11', 0], ['Р-40', 12], ['М-10-01', 3.5], ['О-13-05', 44], ['С-07-05-02', 1]]) {
    assert.deepEqual(readKmHash(kmHash(ref, km)), { ref, km }, ref);
  }
});

test('приймається й кирилиця з месенджера, а стороннє ні', () => {
  assert.deepEqual(readKmHash(`#${encodeURIComponent('М-06')}/773,5`), { ref: 'М-06', km: 773.5 });
  for (const other of ['', '#', '#signin=abc', '#signin-error=google', '#M-06', '#M-06/abc', '#M-06/99999', '#XX/5', '#M-06/5/6', '#%E0%A4%A/5']) {
    assert.equal(readKmHash(other), null, other);
  }
});

test('посилання на карту веде на точні координати', () => {
  assert.equal(mapUrl({ lat: 48.454601, lon: 22.694 }), 'https://maps.google.com/?q=48.45460,22.69400');
});
