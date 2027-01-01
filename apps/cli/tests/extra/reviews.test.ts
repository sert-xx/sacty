import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creator, id, run, task } from './support.js';
test('review commands keep host, actor, selection, and digest separate', async () => {
  const url = 'https://code.example.org/team/shop/pull/42';
  const digest = 'a'.repeat(64);
  const seen: unknown[] = [];
  const api = {
    reviewPull: async (input: unknown, by: unknown) => {
      seen.push([input, by]);
      return task();
    },
    postReview: async (ref: string, selection: unknown, by: unknown) => {
      seen.push([ref, selection, by]);
      return task();
    },
    appendRepair: async (ref: string, n: number, value: string, by: unknown) => {
      seen.push([ref, n, value, by]);
      return task();
    },
  };
  await run(api, ['review-pr', '-project', 'shop', '-target', 'api', '-url', url]);
  await run(api, ['review-post', id, '-rev', '4', '-select', 'a,b', '-omit', 'not applicable']);
  await run(api, ['repair-append', id, '-rev', '5', '-digest', digest]);
  assert.deepEqual(seen, [
    [{ project: 'shop', target: 'api', url, backend: undefined }, creator],
    [id, { revision: 4, selected: ['a', 'b'], omitted: 'not applicable' }, creator],
    [id, 5, digest, creator],
  ]);
  await assert.rejects(run(api, ['review-post', id, '-rev', '4']));
  await assert.rejects(run(api, ['repair-append', id, '-rev', '5', '-digest', 'incomplete']));
  assert.equal(seen.length, 3);
});
