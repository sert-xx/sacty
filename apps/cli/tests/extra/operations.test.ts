import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Service } from '@sacty/application/service';
import { creator, run, id, task } from './support.js';

test('only the explicit operation command can supply a change, reconciliation cannot change it', async () => {
  const payload = {
    connection: 'desk',
    intent: 'replace',
    binding: 'd'.repeat(64),
    instruction: '指定した状態に更新',
    value: 'open',
  };
  const decision = { revision: 6, action: 'reconcile' };
  const calls: unknown[] = [];
  const methods: Partial<Service> = {
    startOperation: async (cmd, key, by) => {
      calls.push([cmd, key, by]);
      return task();
    },
    decideOperation: async (key, cmd, by) => {
      calls.push([key, cmd, by]);
      return task();
    },
  };
  const start = ['operate', '-key', 'single'];
  await run(methods, start, { input: JSON.stringify(payload) });
  await run(methods, ['operation-decision', id], { input: JSON.stringify(decision) });
  await assert.rejects(run(methods, start, { input: JSON.stringify({ ...payload, token: 'unused' }) }));
  await assert.rejects(
    run(methods, ['operation-decision', id], { input: JSON.stringify({ ...decision, value: 'closed' }) }),
  );
  assert.deepEqual(calls, [
    [payload, 'single', creator],
    [id, decision, creator],
  ]);
});
