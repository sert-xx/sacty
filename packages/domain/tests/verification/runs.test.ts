import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { CheckRecord, Feedback, Task, Verification } from '@sacty/contracts/task';

import {
  failureDiagnostic,
  failureFingerprint,
  matchesRecord,
  recordVerification,
  unreachedFailures,
} from '../../src/verification.js';
import type { Trend } from '../../src/verification/runs.js';
import { failureTrend, orderKey, orderNumber } from '../../src/verification/runs.js';
import { candidate, check, failure, newTask, verify } from './support.js';

type Step = readonly [version: string, checks: Check[], order?: number[]];

function replay(steps: readonly Step[], start: Task = newTask()): Task {
  return steps.reduce((task, [version, checks, order]) => verify(task, version, checks, order), start);
}

function lastRun({ verifications = [] }: Task): Verification {
  const last = verifications.at(-1);
  assert.ok(last);
  return last;
}

const withdraw = (ref: string): Feedback => ({ revision: 9, ref, mode: 'withdraw', reason: '別の原因だった' });

test('a command keeps its key when its position moves', () => {
  const cases: [order: number[] | undefined, index: number, key: number, number: number][] = [
    [undefined, 2, 2, 3],
    [[0, -2], 1, -2, 2],
    [[0, -1, -2], 2, -2, 3],
    [[0, -2], 5, 5, 0],
  ];
  for (const [order, index, key, number] of cases) {
    assert.equal(orderKey(order, index), key);
    assert.equal(orderNumber(order, key), number);
  }
  assert.equal(orderNumber(undefined, -2), 0);
});

test('a record summarizes every failure and stays bound to its original', () => {
  const checks = [check('a'), failure('b'), failure('c', '')];
  const task = replay([['v1', checks, [0, 1, -1]]]);
  const run = lastRun(task);
  assert.deepEqual(run, {
    id: 'run-1',
    record_digest: digest({ digest: 'v1', checks }),
    image: 'worker',
    pin_digest: 'pin',
    revision: 1,
    candidate_id: 'id-v1',
    digest: 'v1',
    check_order: [0, 1, -1],
    count: 3,
    failed: 2,
    diagnostic: failureFingerprint(checks[1]),
    additional_failures: { '3': '' },
  });
  assert.deepEqual(
    [1, 2, 3].map((number) => failureDiagnostic(run, number)),
    [undefined, failureFingerprint(checks[1]), ''],
  );

  const passed = lastRun(replay([['v1', [check('a')]]]));
  assert.equal(passed.failed, undefined);
  assert.equal(passed.additional_failures, undefined);
  assert.throws(() => recordVerification(newTask({ candidate: candidate('v1') }), checks, undefined));
});

test('an original that contradicts its summary is rejected', () => {
  const checks = [check('a'), failure('b'), failure('c')];
  const run = lastRun(replay([['v1', checks]]));
  const record: CheckRecord = { digest: 'v1', checks };
  assert.ok(matchesRecord(run, record));
  const runs: Partial<Verification>[] = [
    { digest: 'v2' },
    { count: 2 },
    { count: 0 },
    { failed: undefined },
    { failed: 1 },
    { diagnostic: 'other' },
    { additional_failures: undefined },
    { additional_failures: { '1': '' } },
    { record_digest: undefined },
  ];
  for (const change of runs) {
    assert.equal(matchesRecord({ ...run, ...change }, record), false, JSON.stringify(change));
  }
  assert.equal(matchesRecord(run, { ...record, checks: [check('a'), failure('b'), check('c')] }), false);
  assert.equal(matchesRecord(run, { ...record, digest: 'v2' }), false);
});

test('a trend compares the same command across versions', () => {
  const x = failure('a', 'x');
  const y = failure('a', 'y');
  const ok = check('a');
  const clipped = failure('a', 'x', { truncated: true });
  const c = failure('c', 'x');
  const third = [ok, check('b'), c];
  const repeated: Trend = { change: 'repeated', failed: 1 };
  const cases: [name: string, history: Step[], now: Step, number: number, expected: Trend | undefined][] = [
    ['first failure', [], ['now', [x]], 1, undefined],
    ['success', [['v1', [x]]], ['now', [ok]], 1, undefined],
    ['same failure', [['v1', [x]]], ['now', [x]], 1, repeated],
    ['another failure', [['v1', [y]]], ['now', [x]], 1, undefined],
    [
      'only the latest',
      [
        ['v1', [x]],
        ['v2', [y]],
      ],
      ['now', [x]],
      1,
      undefined,
    ],
    ['not comparable', [['v1', [clipped]]], ['now', [clipped]], 1, undefined],
    [
      'relapse',
      [
        ['v1', [x]],
        ['v2', [ok]],
        ['v3', [ok]],
      ],
      ['now', [x]],
      1,
      { change: 'relapsed', failed: 1, passed: 3, same: true },
    ],
    [
      'relapse with another output',
      [
        ['v1', [y]],
        ['v2', [ok]],
      ],
      ['now', [x]],
      1,
      { change: 'relapsed', failed: 1, passed: 2, same: false },
    ],
    [
      'broken',
      [
        ['v1', [ok]],
        ['v2', [ok]],
      ],
      ['now', [x]],
      1,
      { change: 'broken', passed: 2 },
    ],
    [
      'same version',
      [
        ['v1', [x]],
        ['now', [ok]],
      ],
      ['now', [x]],
      1,
      repeated,
    ],
    ['further failure', [['v1', [y, check('b'), c]]], ['now', third], 3, repeated],
    ['not reached before', [['v1', [x]]], ['now', third], 3, undefined],
    ['moved', [['v1', [ok, c], [0, -2]]], ['now', third, [0, -1, -2]], 3, repeated],
    ['another command', [['v1', [ok, c], [0, -2]]], ['now', third], 3, undefined],
  ];
  for (const [name, history, now, number, expected] of cases) {
    const task = replay(history);
    assert.deepEqual(failureTrend(task, lastRun(replay([now], task)), number), expected, name);
  }
});

test('withdrawn logs and earlier criteria are not part of a trend', () => {
  const x = failure('a', 'x');
  const task = replay([['v1', [x]]]);
  const next = (start: Task): string[] => verify(start, 'now', [x]).check_notes ?? [];
  assert.match(next(task).join(), /^別の差分でも検証 1 が r1 と同じ/);
  assert.deepEqual(next({ ...task, feedback: [withdraw('check-1-1')] }), []);
  assert.deepEqual(next({ ...task, amendments: [{ revision: 2, number: 2, after: '新しい条件' }] }), []);
});

test('each failure of one verification has its own note', () => {
  const [x, y] = [failure('a', 'x'), failure('b', 'y')];
  const task = replay([
    ['v1', [x, y]],
    ['v2', [check('a'), y]],
    ['v3', [x, y]],
  ]);
  const [first, second, ...others] = task.check_notes ?? [];
  assert.match(first, /検証 1 が失敗（r1）から成功（r2）.*一致します/);
  assert.match(second, /検証 2 が r2 と同じ/);
  assert.deepEqual(others, []);
});

test('only the latest result of an unreached command is pending', () => {
  const [a, b, c] = [check('a'), check('b'), check('c')];
  const history: Step[] = [
    ['v1', [a, b, c, failure('d')]],
    ['v2', [a, b, c, check('d')]],
    ['v3', [a, b, failure('c')]],
    ['v4', [a, b, failure('c')]],
    ['v5', [a, failure('b')]],
    ['v6', [failure('a')]],
  ];
  const task = replay(history);
  const pending = (found: Task): number[] => unreachedFailures(found).map(({ revision }) => revision);
  const edited = (revision: number, change: Partial<Verification>): Task => ({
    ...task,
    verifications: task.verifications?.map((run) => (run.revision === revision ? { ...run, ...change } : run)),
  });
  assert.deepEqual(pending(task), [5, 4]);
  assert.deepEqual(pending({ ...task, feedback: [withdraw('check-5-2')] }), [4]);
  assert.deepEqual(pending(edited(5, { pin_digest: 'old' })), [4]);
  assert.deepEqual(pending(edited(5, { image: 'old' })), [4]);
  assert.deepEqual(pending(edited(5, { conditions_revision: 1 })), []);
  assert.deepEqual(pending(edited(4, { count: 9 })), [5]);

  assert.deepEqual(pending(replay(history.slice(5))), []);
  assert.deepEqual(pending(verify(task, 'v7', [a])), []);
  assert.deepEqual(pending(verify(task, 'v7', [failure('a'), b, c, check('d')])), []);
  assert.deepEqual(pending({ ...task, checks: [a] }), []);
  assert.deepEqual(pending({ ...task, candidate: candidate('v6', { id: 'other' }) }), []);
  assert.deepEqual(pending({ ...task, candidate: candidate('v7') }), []);
  assert.deepEqual(pending({ ...task, amendments: [{ revision: 7, number: 2, after: '新しい条件' }] }), []);
});

test('an unreached command is followed when its position moves', () => {
  const a = check('a');
  const first: Step = ['v1', [a, failure('c')], [0, -2]];
  const last: Step = ['v3', [a, failure('b')], [0, -1, -2]];
  const pending = (...steps: Step[]): number[] =>
    unreachedFailures(replay(steps)).map(({ revision }) => revision);
  assert.deepEqual(pending(first, last), [1]);
  assert.deepEqual(pending(first, ['v2', [a, check('b')], [0, -1]], last), [1]);
  assert.deepEqual(pending(first, ['v3', [failure('a')], [0, -1]]), []);
});
