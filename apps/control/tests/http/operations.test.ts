import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localHeaders, recorder, start } from './support.js';

test('an external action takes only an exact human request and uses the authenticated creator', async (t) => {
  const id = 'a'.repeat(32);
  const { calls, service } = recorder({ id, revision: 1 });
  const send = await start(t, { service });
  const line = 'POST /api/operations';
  const body = {
    connection: 'inventory',
    binding: 'b'.repeat(64),
    instruction: '受付を終了',
    intent: 'replace',
    value: 'closed',
  };
  const headers = { ...localHeaders, 'Idempotency-Key': 'single' };
  for (const extra of [
    { by: 'someone' },
    { body: 'issue' },
    { url: 'https://example.invalid' },
    { intent: 'suggest' },
    { intent: 'inspect' },
    { route: 'disabled' },
    { binding: 'unknown' },
  ])
    assert.equal((await send({ line, body: { ...body, ...extra }, headers })).status, 400);
  assert.equal((await send({ line, body, headers: localHeaders })).status, 400);
  assert.equal((await send({ line, body, headers })).status, 201);
  const decide = 'POST /api/tasks/' + id + '/operation';
  const retry = { revision: 4, action: 'reconcile' };
  assert.equal(
    (await send({ line: decide, body: { ...retry, value: 'other' }, headers: localHeaders })).status,
    400,
  );
  assert.equal((await send({ line: decide, body: retry, headers: localHeaders })).status, 200);
  const actor = { id: 'local', name: 'ローカル利用者', source: 'local' };
  assert.deepEqual(calls, [
    ['startOperation', body, 'single', actor],
    ['decideOperation', id, retry, actor],
  ]);
});
