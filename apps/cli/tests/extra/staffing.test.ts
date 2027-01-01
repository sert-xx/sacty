import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Service } from '@sacty/application/service';
import { creator, id, run, task } from './support.js';
test('switch the selected stage only and distinguish restarting from the next reservation', async () => {
  const calls: unknown[] = [];
  const methods: Partial<Service> = {
    reassign: async (taskId, move, by) => {
      calls.push([taskId, move, by]);
      return task({ state: 'stopping' });
    },
  };
  const args = ['reassign', id, '-rev', '12', '-stage', 'implement', '-provider', 'claude'];
  await run(methods, args);
  await run(methods, [...args, '-restart']);
  assert.deepEqual(
    calls,
    ['next', 'restart'].map((when) => [
      id,
      { revision: 12, stage: 'implement', provider: 'claude', when },
      creator,
    ]),
  );
  for (const suffix of [
    ['-model', 'any'],
    ['-stage', 'verify'],
    ['-provider', 'unregistered'],
    ['-provider', 'auto', '-restart'],
  ]) {
    await assert.rejects(run(methods, [...args, ...suffix]));
  }
  assert.equal(calls.length, 2);
});
