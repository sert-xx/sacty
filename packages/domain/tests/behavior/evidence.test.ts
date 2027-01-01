import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BehaviorRun, Candidate, Task, Verification } from '@sacty/contracts/task';

import type { MeasuredTask } from '../../src/behavior.js';
import { currentRun, linkedRuns, resumable, startRun } from '../../src/behavior.js';
import { failed, ok } from './support.js';

type Example = MeasuredTask & Pick<Task, 'measuring'>;

const criteria = ['在庫を負にしない'];
const comparison = { command: ['/opt/bin/probe'], input: 'qty を整数で一つ指定します。' };
const candidate = (id: string): Candidate => ({
  id,
  digest: `digest-${id}`,
  paths: [],
  added: 1,
  deleted: 0,
  summary: '',
});
const verification = (id: string): Verification => ({
  id,
  revision: 1,
  candidate_id: 'c1',
  digest: 'digest-c1',
  count: 1,
});

const task: Example = {
  id: 'task',
  base: 'base',
  pin_digest: 'pin',
  candidate: candidate('c1'),
  check_seal: 'seal',
  verifications: [verification('v1')],
};
const start = (from: MeasuredTask): BehaviorRun => startRun(from, criteria, comparison, 'image');
const finish = (run: BehaviorRun, id: string): BehaviorRun => ({
  ...run,
  id,
  probe_id: run.probe_id ?? id,
  summary: '出庫',
  input: '{"qty":2}',
  before: ok('{"qty":0}'),
  after: ok('{"qty":-1}'),
  status: 'different',
});
const done = finish(start(task), 'r1');

/** Each changes something that the evidence depends on. */
const changes: Partial<Example>[] = [
  { candidate: candidate('c2') },
  { candidate: { ...candidate('c1'), digest: 'other' } },
  { check_seal: 'other' },
  { verifications: [verification('v1'), verification('v2')] },
  { amendments: [{ revision: 3, number: 1, before: '在庫を負にしない', after: '在庫不足を警告する' }] },
  { pin_digest: 'other' },
  { base: 'other' },
  { id: 'other' },
];

test('only the last finished run of this version is current', () => {
  assert.equal(currentRun({ ...task, behavior: [done] }), done);
  for (const change of [...changes, { candidate: undefined }, { measuring: start(task) }, { behavior: [] }]) {
    assert.equal(currentRun({ ...task, behavior: [done], ...change }), undefined, JSON.stringify(change));
  }
});

test('an incomplete or contradictory run is not current', () => {
  const skipped: BehaviorRun = {
    ...start(task),
    id: 'r1',
    probe_id: 'r1',
    summary: '対象外',
    status: 'skipped',
  };
  const unread: BehaviorRun = { ...done, after: failed('timeout'), status: 'unknown' };
  for (const run of [skipped, { ...skipped, status: 'no_input' as const }, unread]) {
    assert.equal(currentRun({ ...task, behavior: [run] }), run);
  }
  for (const run of [
    { ...done, status: undefined },
    { ...done, before: undefined },
    { ...done, after: undefined },
    { ...done, after: ok('{ "qty": -1 }') },
    { ...skipped, input: '{"qty":2}' },
    { ...skipped, after: ok('{}') },
  ]) {
    assert.equal(currentRun({ ...task, behavior: [run] }), undefined, JSON.stringify(run));
  }
});

test('the operation carries over, but no reading or judgment', () => {
  const next: MeasuredTask = { ...task, candidate: candidate('c2'), behavior: [done] };
  const run = start(next);
  assert.deepEqual([run.previous_id, run.candidate_id, run.digest], ['r1', 'c2', 'digest-c2']);
  assert.deepEqual([run.probe_id, run.summary, run.input], ['r1', '出庫', '{"qty":2}']);
  assert.deepEqual(
    [run.id, run.before, run.after, run.status, run.trend],
    Array.from({ length: 5 }, () => undefined),
  );
  assert.notEqual(run.binding, done.binding);
});

test('other criteria or another way to measure need a new operation', () => {
  const next: MeasuredTask = { ...task, behavior: [done] };
  const amendments = [{ revision: 3, number: 1, before: '在庫を負にしない', after: '在庫不足を警告する' }];
  const skipped: BehaviorRun = {
    ...start(task),
    id: 'r1',
    probe_id: 'r1',
    summary: '対象外',
    status: 'skipped',
  };
  for (const run of [
    startRun({ ...next, amendments }, criteria, comparison, 'image'),
    startRun(next, ['在庫不足を警告する'], comparison, 'image'),
    startRun(next, criteria, { ...comparison, input: '別の説明' }, 'image'),
    startRun(next, criteria, comparison, 'other'),
    start({ ...task, behavior: [skipped] }),
  ]) {
    assert.deepEqual([run.previous_id, run.probe_id, run.input], ['r1', undefined, undefined]);
  }
  assert.throws(() => start({ ...task, candidate: undefined }), /候補がありません/);
});

test('an unfinished run continues only for the same evidence', () => {
  const initial = start(task);
  const measuring: BehaviorRun = { ...initial, id: 'r1', probe_id: 'r1', summary: '出庫', input: '{"qty":2}' };
  for (const run of [initial, measuring, { ...measuring, id: 'r2', before: ok('{}') }]) {
    assert.ok(resumable(run, initial));
    for (const change of changes)
      assert.ok(!resumable(run, start({ ...task, ...change })), JSON.stringify(change));
    assert.ok(!resumable(run, start({ ...task, behavior: [done] })));
  }
  assert.ok(!resumable(done, initial));
  // Without an identifier, nothing was recorded that could justify an operation.
  assert.ok(!resumable({ ...measuring, id: undefined }, initial));
});

test('a history without all of its runs is not linked', () => {
  const runs: BehaviorRun[] = [];
  for (const id of ['r1', 'r2', 'r3', 'r4']) runs.push(finish(start({ ...task, behavior: runs }), id));
  const pick = (...positions: number[]): BehaviorRun[] => runs.filter((_, i) => positions.includes(i));
  assert.ok(linkedRuns([]));
  assert.ok(linkedRuns(runs));
  for (const partial of [pick(0, 2, 3), pick(2, 3), [...pick(0, 1), ...pick(1, 2, 3)], [...runs].reverse()]) {
    assert.ok(!linkedRuns(partial), partial.map(({ id }) => id).join());
  }
  assert.ok(!linkedRuns([{ ...done, id: undefined }]));
});
