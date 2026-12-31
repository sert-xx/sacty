import assert from 'node:assert/strict';
import test from 'node:test';

import type { Task, TaskRow } from '@sacty/contracts/task';

import { listRows } from '../src/records/rows.js';
import type { Dependencies } from '../src/service.js';
import { newTask } from './support.js';

/** The row of a single task, together with what a client receives. */
async function rowOf(changes: Partial<Task>): Promise<{ row: TaskRow; json: string }> {
  const task: Task = { ...newTask({ id: 'a' }), revision: 1, created: 0, updated: 0, ...changes };
  const rows = listRows({
    tasks: { get: async () => ({ task, key: 'a', input_hash: 'a' }) } as unknown as Dependencies['tasks'],
    store: { revisions: async () => [{ id: 'a', revision: 1 }] } as unknown as Dependencies['store'],
  });
  const [row] = await rows(1);
  assert.ok('title' in row);
  return { row, json: JSON.stringify(row) };
}

const problem = { code: 'publish', message: '公開先の設定を確認してください' };

test('a row tells how far a change that is decided on GitHub has come, without the reason', async () => {
  const failed = await rowOf({ state: 'ready', stage: 'decide', pr_first: true, problem });
  assert.deepEqual([failed.row.pr_first, failed.row.problem], [true, { code: 'publish' }]);
  assert.doesNotMatch(failed.json, /公開先の設定/);

  for (const pr_status of ['open', 'closed', 'changed', 'merged'] as const) {
    const published = await rowOf({ state: 'published', pr_first: true, pr_head: 'c0ffee1', pr_status });
    assert.equal(published.row.pr_status, pr_status);
    assert.doesNotMatch(published.json, /c0ffee1/);
  }
  const unseen = await rowOf({ state: 'published', pr_first: true });
  assert.ok(!('pr_status' in unseen.row) && !('problem' in unseen.row));
});

test('the row of every other task stays as it was', async () => {
  const { row } = await rowOf({ state: 'approved', stage: 'decide', problem });
  for (const field of ['pr_first', 'pr_status', 'problem']) assert.ok(!(field in row), field);
});
