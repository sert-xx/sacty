import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localHeaders, recorder, start } from './support.js';

test('the session supplies the operator and only known stage preferences reach the service', async (t) => {
  const id = 'a'.repeat(32);
  const { calls, service } = recorder({ id, revision: 9 });
  const send = await start(t, { service });
  const line = 'POST /api/tasks/' + id + '/reassign';
  const input = { revision: 8, stage: 'implement', provider: 'claude', when: 'restart' };
  for (const invalid of [
    { stage: 'verify' },
    { provider: 'other' },
    { auth: 'api-key' },
    { by: 'somebody' },
    { model: 'custom' },
    { revision: '8' },
  ]) {
    assert.equal((await send({ line, body: { ...input, ...invalid }, headers: localHeaders })).status, 400);
  }
  assert.equal((await send({ line, body: input, headers: localHeaders })).status, 200);
  assert.deepEqual(calls, [['reassign', id, input, { id: 'local', name: 'ローカル利用者', source: 'local' }]]);
});
