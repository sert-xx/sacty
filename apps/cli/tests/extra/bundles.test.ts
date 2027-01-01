import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Service } from '@sacty/application/service';
import { run, id, task, creator } from './support.js';

test('a single idempotency key and the authenticated person cover an entire request', async () => {
  const body = {
    project: 'shop',
    title: 'Change API and web',
    request: 'Keep existing clients working',
    targets: [
      { target: 'api', role: 'change' },
      { target: 'web', role: 'change', after: ['api'] },
      { target: 'spec', role: 'reference' },
    ],
  };
  let count = 0;
  const methods: Partial<Service> = {
    startBundle: async (b, key, by) => {
      assert.deepEqual(b, body);
      assert.equal(key, 'same');
      assert.deepEqual(by, creator);
      count++;
      return task({ state: 'coordinating' });
    },
  };
  const command = ['bundle', '-key', 'same'];
  await run(methods, command, { input: JSON.stringify(body) });
  for (const invalid of [
    { ...body, creator },
    { ...body, targets: [...body.targets, body.targets[0]] },
    { ...body, targets: [{ target: 'api', role: 'change', after: ['api'] }] },
  ])
    await assert.rejects(run(methods, command, { input: JSON.stringify(invalid) }));
  assert.equal(count, 1);
});
test('approval includes a reviewed revision and can only retry a named test', async () => {
  const brief = {
    goal: 'Preserve clients',
    approach: ['API', 'Client', 'Deploy'],
    criteria: ['Works'],
    excludes: [],
    question: '',
  };
  const payload = { revision: 42, brief, order: ['api', 'web'], revisions: { api: brief } };
  const methods: Partial<Service> = {
    approveBundle: async (key, value, by) => {
      assert.equal(key, id);
      assert.deepEqual(value, payload);
      assert.deepEqual(by, creator);
      return task();
    },
    retryCombination: async (key, n, name, by) => {
      assert.deepEqual([key, n, name, by], [id, 43, 'check', creator]);
      return task();
    },
  };
  await run(methods, ['bundle-approve', id], { input: JSON.stringify(payload) });
  await run(methods, ['combination-retry', id, '-rev', '43', '-name', 'check']);
  await assert.rejects(run(methods, ['combination-retry', id, '-rev', '43']));
  await assert.rejects(
    run(methods, ['bundle-approve', id], { input: JSON.stringify({ ...payload, extra: true }) }),
  );
});
