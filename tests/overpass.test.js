import test from 'node:test';
import assert from 'node:assert/strict';
import { overpass } from '../scripts/overpass.mjs';

const answer = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const quiet = { sleep: async () => {}, log: () => {} };

test('при невдачі першого дзеркала береться наступне', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(new URL(url).host);
    return calls.length === 1 ? answer({}, false, 504) : answer({ elements: [{ id: 1 }] });
  };
  const elements = await overpass('q', { mirrors: ['https://a.test/x', 'https://b.test/x'], fetchImpl, ...quiet });
  assert.deepEqual(elements, [{ id: 1 }]);
  assert.deepEqual(calls, ['a.test', 'b.test']);
});

test('зауваження сервера про помилку рахується невдачею, а не неповною відповіддю', async () => {
  let calls = 0;
  const fetchImpl = async () => (++calls === 1 ? answer({ remark: 'runtime error: out of memory', elements: [] }) : answer({ elements: [1] }));
  assert.deepEqual(await overpass('q', { mirrors: ['https://a.test/x'], fetchImpl, ...quiet }), [1]);
  assert.equal(calls, 2);
});

test('після всіх кіл помилка називає дзеркало, а очікування зростає', async () => {
  const waits = [];
  const fetchImpl = async () => answer({}, false, 429);
  await assert.rejects(
    overpass('q', { mirrors: ['https://a.test/x'], rounds: 3, fetchImpl, sleep: async (s) => waits.push(s), log: () => {} }),
    /a\.test: HTTP 429/,
  );
  assert.deepEqual(waits.filter((s) => s > 5), [30, 60]);
});

test('порожня відповідь дзеркала рахується невдачею', async () => {
  const answers = [answer({ elements: [] }), answer({}), answer({ elements: [7] })];
  let calls = 0;
  const fetchImpl = async () => answers[calls++];
  assert.deepEqual(await overpass('q', { mirrors: ['https://a.test/x', 'https://b.test/x'], fetchImpl, ...quiet }), [7]);
  assert.equal(calls, 3);
});
