import assert from 'node:assert/strict';
import test from 'node:test';

import type { Lookup, Preparation } from '@sacty/contracts/task';

import { recall } from '../src/history.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask } from './support.js';

const survey = { commit: 'c0ffee', files: 1, bytes: 1, tests: 1, candidates: ['web', 'light'] };
const environment: Preparation = { name: 'web', image: 'worker:1', reason: '候補から選びます', survey };
const definition = { url: 'https://github.com/example/context.git', commit: 'a'.repeat(40), digest: 'd' };
const input = { ...newTask().input, environment: 'web' };

async function read(changes: Parameters<typeof newTask>[0], lookup: Lookup = { ref: 'request' }) {
  const tasks = openTasks(memoryStore());
  const event = { kind: 'created', detail: '' };
  await tasks.create({ key: 'key', input_hash: 'hash' }, newTask({ input, ...changes }), { event });
  return recall({ tasks }, 'task', lookup);
}

test('until an agent has chosen, a record names the values of the first candidate', async () => {
  // A choice that failed or was canceled has no result either.
  for (const state of ['queued', 'running', 'blocked', 'canceled'] as const) {
    for (const lookup of [{ ref: 'request' }, {}]) {
      const journal = await read({ state, stage: 'choose', environment }, lookup);
      assert.deepEqual(journal.provisional, ['environment', 'context'], state);
      // Other readers keep getting the stored values.
      assert.deepEqual([journal.environment, journal.context], ['web', 'base'], state);
    }
  }
});

test('the rules of a registered project are settled before the choice', async () => {
  const journal = await read({ stage: 'choose', environment, definition });
  assert.deepEqual(journal.provisional, ['environment']);
});

test('a settled task has nothing provisional', async () => {
  const settled = [
    { stage: 'plan', environment: { ...environment, method: 'agent' } },
    { stage: 'implement', environment: { ...environment, method: 'requested' } },
    { stage: 'respond', input: newTask().input },
  ] as const;
  for (const changes of settled) {
    const journal = await read(changes);
    assert.equal(JSON.stringify(journal).includes('provisional'), false, changes.stage);
  }
});
