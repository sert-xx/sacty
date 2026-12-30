import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Pinned, Task } from '@sacty/contracts/task';

import { bindObservation } from '../../src/policy.js';
import { observationSeal, workerEvidence } from '../../src/verification.js';
import { candidate, check, failure, listed, newTask, verify } from './support.js';

test('a worker receives the numbers of the tests but not their names', () => {
  const task = verify(newTask(), 'v1', [listed('a', 'a.test.ts'), check('b')]);
  assert.deepEqual(workerEvidence(task), [
    check('a', { test_selection: { count: 1, skipped: 0 } }),
    check('b'),
  ]);
  assert.deepEqual(task.checks?.[0].test_selection?.files, ['a.test.ts']);
  assert.deepEqual(workerEvidence(newTask()), []);
});

test('a withdrawn log keeps its result without its text', () => {
  const selected = failure('b', 'secret detail', { test_selection: { count: 1 } });
  const task = verify(newTask(), 'v1', [failure('a', 'kept'), selected]);
  const feedback = [
    { revision: 2, ref: 'check-1-2', mode: 'withdraw', reason: '別の原因' } as const,
    { revision: 3, ref: 'check-9-1', mode: 'withdraw', reason: '別の検証' } as const,
  ];
  const [kept, hidden] = workerEvidence({ ...task, feedback });
  assert.equal(kept.output, 'kept');
  assert.deepEqual([hidden.exit, hidden.truncated, hidden.test_selection], [1, true, undefined]);
  // The feedback does not record who stopped it.
  assert.equal(hidden.output, '検証ログの参考利用は停止されています。');
});

const pinned: Pinned = {
  project: {
    path: '/synthetic',
    branch: 'main',
    checks: [['run', 'a']],
    max_files: 0,
    max_lines: 0,
    overlap_observations: true,
  },
  backend: { kind: 'docker', image: 'worker' },
  context: {},
  roles: {},
  timeout: 60,
};

test('observations only outlive a change of the commands', () => {
  const report = bindObservation({ summary: '確認した', signals: [] }, 'scope', 'v1');
  const task = newTask({ candidate: candidate('v1'), reports: { scope: report } });
  const seal = observationSeal(task, pinned);
  assert.ok(seal);
  const { project } = pinned;
  assert.equal(observationSeal(task, { ...pinned, project: { ...project, checks: [['run', 'b']] } }), seal);

  const tasks: Partial<Task>[] = [
    { candidate: candidate('v2') },
    { guidance: '別の方針' },
    { answers: { a: { question: '', answer: 'はい' } } },
    { amendments: [{ revision: 2, number: 2, after: '新しい条件' }] },
    { reports: { scope: { ...report, summary: '別の報告' } } },
  ];
  for (const change of tasks) {
    assert.notEqual(observationSeal({ ...task, ...change }, pinned), seal, Object.keys(change).join());
  }
  assert.notEqual(observationSeal(task, { ...pinned, timeout: 61 }), seal);
  assert.notEqual(observationSeal(task, { ...pinned, project: { ...project, source_paths: ['src'] } }), seal);
});

test('reports that depend on the checks are never sealed', () => {
  const report = bindObservation({ summary: '確認した', signals: [] }, 'scope', 'v1');
  const task = newTask({ candidate: candidate('v1'), reports: { scope: report } });
  const project = { ...pinned.project, overlap_observations: false };
  assert.equal(observationSeal(task, { ...pinned, project }), undefined);
  assert.equal(observationSeal({ ...task, reports: {} }, pinned), undefined);
});
