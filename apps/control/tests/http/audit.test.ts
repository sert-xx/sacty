import assert from 'node:assert/strict';
import test from 'node:test';
import { localHeaders, recorder, start } from './support.js';

test('an audit is selected by delivery revision, never by an actor in a client payload', async (t) => {
  const id = '1'.repeat(32);
  const { calls, service } = recorder({ task: id, revision: 3 });
  const send = await start(t, { service });
  const path = '/api/tasks/' + id + '/audit';
  for (const query of [
    '?delivery=0',
    '?delivery=1&delivery=2',
    '?delivery=1e2',
    '?delivery=',
    '?delivery=-2',
  ]) {
    assert.equal((await send({ line: 'GET ' + path + query, headers: localHeaders })).status, 400);
  }
  assert.equal((await send({ line: 'GET ' + path + '?delivery=9', headers: localHeaders })).status, 200);
  const input = { kind: 'report', delivery: 9, revision: 2, note: '手順と結果' };
  const line = 'POST ' + path;
  for (const edit of [
    { note: '   ' },
    { by: 'anonymous' },
    { delivery: '9' },
    { revision: 0 },
    { task: 'not-a-task' },
    { advice: 'x' },
    { kind: 'approve' },
    { note: 'a'.repeat(1001) },
  ]) {
    assert.equal((await send({ line, body: { ...input, ...edit }, headers: localHeaders })).status, 400);
  }
  assert.equal((await send({ line, body: input, headers: localHeaders })).status, 200);
  assert.deepEqual(calls, [
    ['audit', id, 9],
    ['assess', id, input, { source: 'local', id: 'local', name: 'ローカル利用者' }],
  ]);
});
