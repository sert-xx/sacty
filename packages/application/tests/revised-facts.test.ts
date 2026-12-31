import assert from 'node:assert/strict';
import test from 'node:test';

import { describeRevision } from '../src/records/revised.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask } from './support.js';

test('without the originals, a restored version is still named, but no change and no check', async () => {
  const candidate = { id: 'new', digest: 'same', paths: ['a'], added: 1, deleted: 0, summary: '' };
  const sent_back = [
    { revision: 3, candidate_id: 'first', digest: candidate.digest },
    { revision: 5, candidate_id: 'second', digest: 'other' },
  ];
  const checks = [{ command: ['true'], exit: 0, output: '', truncated: false, duration_ms: 1 }];
  const tasks = openTasks(memoryStore());
  const { task } = await tasks.create(
    { key: 'key', input_hash: 'hash' },
    newTask({ state: 'ready', candidate, sent_back, checks }),
    { event: { kind: 'created', detail: '' } },
  );

  const revised = await describeRevision({ tasks }, task);
  // A display in another language builds its text from the facts, so they carry the warning as well.
  assert.deepEqual(revised, {
    summary:
      '修正依頼（r5）時の版を確認できないため、そこからの変更は不明です。全体の差分を確認してください。以前の修正依頼（r3）時の版と同じ内容に戻っています。その指摘が残っていないか確認してください。',
    facts: { revision: 5, comparison: 'unknown', restored: 3 },
  });
});
