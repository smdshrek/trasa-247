import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoice, passedPost, spokenRef } from '../js/voice.js';

test('номер траси читається без дефісів і зайвих нулів', () => {
  assert.equal(spokenRef('М-06'), 'М 6');
  assert.equal(spokenRef('Т-10-12'), 'Т 10 12');
  assert.equal(spokenRef('М-10-01'), 'М 10 1');
});

test('озвучується стовпчик, який щойно проїхали, в обох напрямках', () => {
  assert.equal(passedPost(500.9, 501.1), 501);
  assert.equal(passedPost(501.1, 500.9), 501);
  assert.equal(passedPost(500.2, 500.8), null);
  assert.equal(passedPost(500.5, 503.2), 503);
});

test('голос мовчить, доки його не ввімкнути, і пам\'ятає вибір', () => {
  const spoken = [];
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
  const synth = { getVoices: () => [{ lang: 'en-US' }, { lang: 'uk-UA' }], speak: (s) => spoken.push(s), cancel: () => {} };
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };

  const voice = createVoice(synth, storage);
  voice.say('тихо');
  assert.equal(spoken.length, 0);
  assert.equal(voice.toggle(), true);
  voice.say('Кілометр 501');
  assert.equal(spoken[0].text, 'Кілометр 501');
  assert.equal(spoken[0].voice.lang, 'uk-UA');
  assert.equal(voice.missing(), false);
  assert.equal(createVoice(synth, storage).on, true);
  assert.equal(createVoice(undefined, storage).supported, false);
  delete globalThis.SpeechSynthesisUtterance;
});

test('попередження не переривається звичайною фразою', () => {
  const spoken = [];
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
  const synth = { getVoices: () => [], speak: (s) => spoken.push(s), cancel: () => {} };
  const voice = createVoice(synth, { getItem: () => '1', setItem: () => {} });
  voice.warn('Увага, камера');
  voice.say('Кілометр 501');
  assert.deepEqual(spoken.map((s) => s.text), ['Увага, камера']);
  spoken[0].onend();
  voice.say('Кілометр 502');
  assert.equal(spoken.at(-1).text, 'Кілометр 502');
  delete globalThis.SpeechSynthesisUtterance;
});
