import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { trackCalls } from '../../src/startup/calls.js';

test('calls keep their results, and all that follow each other are waited for', async () => {
  const recorded: string[] = [];
  const original = {
    label: 'service',
    async save(name: string): Promise<string> {
      await sleep(10);
      recorded.push(name);
      return `${this.label} ${name}`;
    },
    fail: () => Promise.reject(new Error('synthetic')),
  };
  const { target, settle } = trackCalls(Object.freeze(original));
  assert.equal(target.label, 'service');
  await assert.rejects(target.fail(), /synthetic/);
  const operation = target.save('first').then(() => target.save('second'));
  await settle(5_000);
  assert.deepEqual(recorded, ['first', 'second']);
  assert.equal(await operation, 'service second');
});

test('a call that never ends is not waited for without limit', async () => {
  const { target, settle } = trackCalls({ hang: () => new Promise<void>(() => undefined) });
  void target.hang();
  const begin = performance.now();
  await settle(20);
  assert.ok(performance.now() - begin < 2_000);
});
