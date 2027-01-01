import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Check } from '@sacty/contracts/job';
import type { Correction, DecisionRecord, Judgment, Report, Reports, Signal } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';

import { bindObservation } from '../../src/policy.js';
import type { EarlierRun, RepairStart } from '../../src/verification.js';
import {
  clearedNotes,
  previousFailure,
  repeatedFix,
  unreachedFailures,
  unreachedNotes,
} from '../../src/verification.js';
import { check, failure, newTask, verify } from './support.js';

const start: RepairStart = {
  required: [
    ['run', 'a'],
    ['run', 'b'],
  ],
  delta: {},
};
const manifest = { 'sub/package.json': { data: '' } };

test('an unreached failure is handed over as past data', () => {
  const handOver = (check: Check, from: RepairStart = start, delta: EarlierRun['delta'] = {}): string => {
    const checks = [{ ...check, command: ['run', 'a'], exit: 0 }, check];
    const task = verify(verify(newTask(), 'v1', checks), 'v2', [failure('a')]);
    return unreachedNotes(
      task,
      from,
      unreachedFailures(task).map((run) => ({ run, checks, delta })),
    );
  };
  const lint = failure('b', 'lint details\n');
  const text = handOver(lint);
  assert.match(text, /未確認/);
  assert.match(text, /\n検証 2（r1、差分 v1） \{.*"output":"lint details","truncated":false\}$/);
  assert.match(handOver(failure('b', 'x'.repeat(2000))), /x…","truncated":true\}$/);

  assert.equal(handOver(lint, { ...start, delta: manifest }), '');
  assert.notEqual(handOver(lint, { ...start, delta: manifest }, manifest), '');
  assert.equal(handOver(lint, { ...start, required: [start.required[0], ['run', 'other']] }), '');
  assert.equal(handOver(lint, { ...start, required: start.required.slice(0, 1) }), '');
  assert.equal(unreachedNotes(newTask(), start, []), '');
});

const before = [failure('a', 'noise\nsrc/a.ts:1: error TS1\n'), failure('b', 'x')];
const repaired = verify(verify(newTask(), 'v1', before), 'v2', [check('a'), failure('b', 'y')]);

function cleared(task: Task, from: RepairStart = start, checks: Check[] = before): string {
  const run = previousFailure(task);
  assert.ok(run);
  return clearedNotes(task, from, { run, checks, delta: {} });
}

test('a failure that was resolved must not return with the next repair', () => {
  assert.match(cleared(repaired), /再発しない.*\n検証 1（r1、差分 v1） "src\/a\.ts:1: error TS1"$/);
  assert.match(cleared(repaired, start, [failure('a', '\n first\nsecond'), before[1]]), / "first"$/);
  assert.equal(cleared(repaired, { ...start, delta: manifest }), '');
  assert.equal(
    cleared(repaired, {
      ...start,
      required: [
        ['run', 'hidden'],
        ['run', 'b'],
      ],
    }),
    '',
  );
  const feedback = [{ revision: 3, ref: 'check-1-1', mode: 'withdraw', reason: '別の原因' } as const];
  assert.equal(cleared({ ...repaired, feedback }), '');
  const nothing = verify(verify(newTask(), 'v1', before), 'v2', before);
  assert.equal(cleared(nothing), '');
});

test('the previous failure is only used under the same conditions', () => {
  assert.equal(previousFailure(repaired)?.revision, 1);
  const cases: [name: string, task: Task][] = [
    ['single run', verify(newTask(), 'v1', before)],
    ['same version', verify(verify(newTask(), 'v1', before), 'v1', before)],
    ['passed before', verify(verify(newTask(), 'v1', [check('a')]), 'v2', before)],
    ['passed now', verify(repaired, 'v3', [check('a'), check('b')])],
    ['merging', { ...repaired, merge: {} }],
    ['amended', { ...repaired, amendments: [{ revision: 3, number: 2, after: '新しい条件' }] }],
    ['other settings', { ...repaired, pin_digest: 'new' }],
    ['other checks', { ...repaired, checks: before }],
  ];
  for (const [name, task] of cases) assert.equal(previousFailure(task), undefined, name);
});

const correction: Correction = {
  refs: [],
  basis: 'regression',
  source: '在庫不足でも負数を表示しなかった',
  example: '下限でマイナスになる',
  expected: '0 を返す',
};
const signal: Signal = {
  file: 'src/stock.mjs',
  line: 1,
  fact: '2件で失敗',
  impact: '集計が空になる',
  uncertainty: '',
};

function decision(digest: string, changes: Partial<Judgment>, reports: Reports = {}): DecisionRecord {
  return {
    id: `decision-${digest}`,
    candidate_id: `id-${digest}`,
    digest,
    inputs: digest,
    reports,
    judgment: { verdict: 'change', action: '判断の詳しい理由', responses: [], ...changes },
  };
}

/** A task whose first version led to one decision, and whose second is being judged. */
function judged(old: DecisionRecord, changes: Partial<Task> = {}): Task {
  const task = verify(verify(newTask(), 'v1', [check('a')]), 'v2', [check('a')]);
  return { ...task, tried: ['v1', 'v2'], decisions: [old], ...changes };
}

test('the same correction is noticed whoever reported it', () => {
  const first = decision('v1', { corrections: [correction] });
  const next = decision('v2', { corrections: [{ ...correction, refs: ['acceptance-2'] }] });
  const note = repeatedFix(judged(first), next) ?? '';
  assert.match(note, /^修正 1 は総合判断 1 と/);
  assert.ok(!note.includes(first.judgment.action));

  const others: [name: string, old: DecisionRecord, changes?: Partial<Task>][] = [
    ['same version', { ...first, digest: 'v2', candidate_id: 'id-v2' }],
    ['other criteria', { ...first, conditions_revision: 1 }],
    ['only a question', decision('v1', { verdict: 'unsure', corrections: [correction] })],
    ['new direction', first, { tried: ['v2'] }],
    ['older cycle', first, { tried: ['v2', 'v3'] }],
    ['withdrawn', first, { feedback: [{ revision: 3, ref: 'decision-1', mode: 'reject', reason: '誤り' }] }],
    ...(['basis', 'source', 'example', 'expected'] as const).map((field): [string, DecisionRecord] => {
      const other = { ...correction, [field]: field === 'basis' ? 'explicit' : '別の内容' };
      return [field, decision('v1', { corrections: [other] })];
    }),
  ];
  for (const [name, old, changes] of others) {
    assert.equal(repeatedFix(judged(old, changes), next), undefined, name);
  }
  assert.equal(repeatedFix(judged(first), decision('v2', { verdict: 'pass' })), undefined);
});

test('a recreated patch belongs to a new cycle', () => {
  const first = decision('v1', { corrections: [correction] });
  const next = decision('v2', { corrections: [correction] });
  const task = judged(first);
  const change = { digest: 'v1', candidate_id: 'recreated' };
  const verifications = task.verifications?.map((run) => ({ ...run, ...change }));
  assert.equal(repeatedFix({ ...task, verifications }, next), undefined);
});

test('an adopted finding is recognized after its line has moved', () => {
  const adopted = (
    digest: string,
    use: 'fix' | 'dismiss',
    found: Signal = signal,
    lens: Report['lens'] = 'acceptance',
  ): DecisionRecord => {
    const report = bindObservation({ summary: '確認', signals: [found] }, lens, digest);
    return decision(digest, { responses: [{ ref: `${lens}-1`, use, reason: '条件1' }] }, { [lens]: report });
  };
  const task = judged(adopted('v1', 'fix'));
  assert.notEqual(repeatedFix(task, adopted('v2', 'fix', signal, 'maintenance')), undefined);
  // An earlier problem only repeats what its own decision had already adopted.
  assert.equal(repeatedFix(task, adopted('v2', 'fix', signal, 'earlier')), undefined);
  assert.match(
    repeatedFix(task, adopted('v2', 'fix', { ...signal, line: 4 })) ?? '',
    /総合判断 1 で修正対象とした src\/stock\.mjs の指摘/,
  );
  assert.equal(repeatedFix(task, adopted('v2', 'dismiss')), undefined);
  assert.equal(repeatedFix(task, adopted('v2', 'fix', { ...signal, file: 'src/other.mjs' })), undefined);
  assert.equal(repeatedFix(judged(adopted('v1', 'dismiss')), adopted('v2', 'fix')), undefined);
});
