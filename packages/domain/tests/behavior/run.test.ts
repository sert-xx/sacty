import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Observation } from '@sacty/contracts/policy';
import type { BehaviorRun } from '@sacty/contracts/task';

import { compareReadings } from '../../src/behavior/run.js';
import { behaviorStage, nextStep, withOperation, withoutOperation, withSample } from '../../src/behavior.js';
import { sampleKey } from '../../src/job.js';
import { failed, ok, runWith } from './support.js';

const command = ['/opt/bin/probe', '--json'];
const proposal: Observation = { summary: '残数を超える出庫', signals: [], probe_input: '{ "qty": 2 }' };

const pair = (probe_id: string, before: string, after: string): BehaviorRun =>
  runWith({ probe_id, before: ok(`{"v":"${before}"}`), after: ok(`{"v":"${after}"}`) });
const unread = (run: BehaviorRun): BehaviorRun => ({ ...run, after: failed('timeout') });

test('the base is measured first and never replaces the candidate', () => {
  const probe_id = 'probe';
  const cases: [Partial<BehaviorRun>, string, string][] = [
    [{}, 'propose', 'observe'],
    [{ probe_id }, 'measure_before', 'verify'],
    [{ probe_id, before: ok('{}') }, 'measure_after', 'verify'],
    [{ probe_id, before: failed('timeout') }, 'measure_after', 'verify'],
    [{ probe_id, status: 'skipped' }, 'judge', 'decide'],
    [{ probe_id, status: 'no_input' }, 'judge', 'decide'],
    [{ probe_id, before: ok('{}'), after: ok('{}'), status: 'same' }, 'judge', 'decide'],
  ];
  for (const [fields, step, stage] of cases) {
    assert.equal(nextStep(runWith(fields)), step);
    assert.equal(behaviorStage(runWith(fields)), stage);
  }
});

test('a candidate is related to the earlier ones', () => {
  const noControl = { ...pair('op', 'A', 'X'), before: failed('unavailable') };
  const cases: [string, BehaviorRun[], BehaviorRun, string, string?][] = [
    ['first match', [], pair('op', 'A', 'A'), 'same'],
    ['first difference', [], pair('op', 'A', 'X'), 'different'],
    ['same as the last candidate', [pair('op', 'A', 'X')], pair('op', 'A', 'X'), 'different', 'unchanged'],
    ['still equal to the base', [pair('op', 'A', 'A')], pair('op', 'A', 'A'), 'same', 'unchanged'],
    ['a new value', [pair('op', 'A', 'X')], pair('op', 'A', 'Y'), 'different', 'changed'],
    [
      'back to an earlier value',
      [pair('op', 'A', 'X'), pair('op', 'A', 'Y')],
      pair('op', 'A', 'X'),
      'different',
      'returned',
    ],
    [
      'back to the base',
      [pair('op', 'A', 'A'), pair('op', 'A', 'Y')],
      pair('op', 'A', 'A'),
      'same',
      'returned',
    ],
    [
      'the latest match takes precedence',
      [pair('op', 'A', 'Y'), pair('op', 'A', 'X'), pair('op', 'A', 'Y')],
      pair('op', 'A', 'Y'),
      'different',
      'unchanged',
    ],
    [
      'an unreadable candidate has no trend',
      [pair('op', 'A', 'X'), unread(pair('op', 'A', 'Y'))],
      pair('op', 'A', 'X'),
      'different',
      'unchanged',
    ],
    ['another operation is unrelated', [pair('old', 'B', 'X')], pair('op', 'A', 'X'), 'different'],
    ['an unreadable base is no control', [noControl], pair('op', 'A', 'X'), 'different'],
    ['the base drifted', [pair('op', 'A', 'X')], pair('op', 'B', 'Y'), 'unstable_base'],
    [
      'a repeated candidate does not mask the drift',
      [pair('op', 'A', 'X'), pair('op', 'B', 'Y')],
      pair('op', 'B', 'Y'),
      'unstable_base',
    ],
    [
      'an unreadable candidate keeps its control',
      [unread(pair('op', 'A', 'X')), pair('op', 'B', 'Y')],
      pair('op', 'B', 'Y'),
      'unstable_base',
    ],
  ];
  for (const [name, earlier, run, status, trend] of cases) {
    assert.deepEqual(compareReadings(run, earlier), trend === undefined ? { status } : { status, trend }, name);
  }
});

test('a comparison needs two confirmed readings', () => {
  const run = pair('op', 'A', 'X');
  // The last one is not canonical, so a worker cannot have measured it.
  const unusable = [
    undefined,
    failed('unstable'),
    failed('invalid'),
    failed('unavailable'),
    ok('{ "v": "A" }'),
  ];
  for (const sample of unusable) {
    for (const part of [{ before: sample }, { after: sample }, { before: sample, after: sample }]) {
      assert.deepEqual(compareReadings({ ...run, ...part }, [pair('op', 'A', 'X')]), { status: 'unknown' });
    }
  }
});

test('one operation is measured on both versions', () => {
  const started = Object.freeze(runWith({}));
  const proposed = withOperation(started, 'a1', proposal);
  assert.deepEqual(proposed, {
    ...started,
    id: 'a1',
    probe_id: 'a1',
    summary: proposal.summary,
    input: '{"qty":2}',
  });

  const sample = (id: string, value: string) => ({ ...ok(value), key: sampleKey(id, command, '{"qty":2}') });
  const base = withSample(proposed, 'a2', command, sample('a2', '{"qty":0}'), []);
  assert.equal(nextStep(base), 'measure_after');
  assert.equal(base.probe_id, 'a1');

  const done = withSample(base, 'a3', command, sample('a3', '{"qty":-1}'), []);
  assert.deepEqual(done, { ...base, id: 'a3', after: sample('a3', '{"qty":-1}'), status: 'different' });
  assert.throws(
    () => withSample(done, 'a4', command, sample('a4', '{"qty":0}'), []),
    /測定する操作がありません/,
  );
});

test('an unreadable base does not end the run', () => {
  const run = withOperation(runWith({}), 'a1', proposal);
  const timeout = (id: string) => ({ ...failed('timeout'), key: sampleKey(id, command, '{"qty":2}') });
  const base = withSample(run, 'a2', command, timeout('a2'), []);
  assert.equal(nextStep(base), 'measure_after');
  assert.equal(withSample(base, 'a3', command, timeout('a3'), []).status, 'unknown');
});

test('a sample of another attempt, command or input is rejected', () => {
  const run = withOperation(runWith({}), 'a1', proposal);
  const keys = [
    sampleKey('a1', command, '{"qty":2}'),
    sampleKey('a2', ['/opt/bin/probe'], '{"qty":2}'),
    sampleKey('a2', command, '{"qty":3}'),
  ];
  for (const sample of [undefined, ...keys.map((key) => ({ ...ok('{}'), key }))]) {
    assert.throws(() => withSample(run, 'a2', command, sample, []), /一致しません/);
  }
});

test('a proposal is an operation or a reasoned refusal', () => {
  const run = runWith({});
  const skipped = withOperation(run, 'a1', { summary: '出力に影響しない変更', signals: [] });
  assert.deepEqual([skipped.status, skipped.input, nextStep(skipped)], ['skipped', undefined, 'judge']);
  const missing = withoutOperation(run, 'a1');
  assert.deepEqual([missing.status, missing.input, nextStep(missing)], ['no_input', undefined, 'judge']);

  const signal = { file: 'src/a.ts', line: 1, fact: '事実', impact: '影響', uncertainty: '' };
  assert.throws(() => withOperation(run, 'a1', { ...proposal, signals: [signal] }), /操作と根拠だけ/);
  assert.throws(() => withOperation(run, 'a1', { ...proposal, summary: '' }), /要約/);
  for (const probe_input of ['not an object', '[]', '{"a":1,"a":2}']) {
    assert.throws(() => withOperation(run, 'a1', { ...proposal, probe_input }), /一つのJSONオブジェクト/);
  }
  assert.throws(() => withOperation(skipped, 'a2', proposal), /既に決まっています/);
  assert.throws(() => withoutOperation(skipped, 'a2'), /既に決まっています/);
});
