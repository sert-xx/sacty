import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DecisionRecord, Judgment, ResponseUse } from '@sacty/contracts/policy';
import type { BehaviorRun, Task } from '@sacty/contracts/task';

import type { BehaviorHistory } from '../../src/behavior.js';
import {
  behaviorHistory,
  comparisonText,
  reconsideration,
  repairBases,
  restorableRun,
  startingPoint,
  unresolvedOperation,
  watchedValues,
} from '../../src/behavior.js';
import { failed, measured } from './support.js';

const base = '{"ok":false,"qty":0}';
const broken = '{"ok":true,"qty":-1}';

const version = (number: number): Pick<BehaviorRun, 'candidate_id' | 'digest'> => ({
  candidate_id: `c${number}`,
  digest: `d${number}`,
});

function judge(use: ResponseUse, fields: Partial<Judgment> = {}): Judgment {
  const responses = [{ ref: 'comparison-1', use, reason: '残数を確認' }];
  return { verdict: use === 'fix' ? 'change' : 'pass', action: '次の行動', responses, ...fields };
}

function record(number: number, judgment: Judgment, conditions_revision?: number): DecisionRecord {
  return { id: `j${number}`, ...version(number), inputs: '', reports: {}, judgment, conditions_revision };
}

/** Each result was measured on the next version. All but the last were sent back for the same values. */
function repaired(watch: string[] | undefined, ...results: string[]): BehaviorHistory {
  const runs = results.map((after, i) => measured(base, after, version(i + 1)));
  const decisions = runs.slice(0, -1).map((_, i) => record(i + 1, judge('fix', { watch })));
  return historyOf(runs, decisions);
}

function historyOf(behavior: BehaviorRun[], decisions: DecisionRecord[], withdrawn?: string): BehaviorHistory {
  const current = behavior.at(-1);
  assert.ok(current);
  return behaviorHistory({ behavior, decisions }, current, (ref) => ref === withdrawn);
}

test('a retraction is needed until the watched values move', () => {
  const cases: [string, string, string[], boolean, string[]][] = [
    ['resolved', '{"ok":true,"qty":0}', ['/qty'], false, ['/qty\u3000-1 → 0']],
    ['masked', '{"extra":1,"ok":true,"qty":-1}', ['/qty'], true, ['/qty\u3000-1 → -1']],
    ['deleted', '{"ok":true}', ['/qty'], true, ['/qty\u3000-1 → （なし）']],
    ['multiple', '{"ok":true,"qty":0}', ['/qty', '/ok'], true, ['/ok\u3000true → true', '/qty\u3000-1 → 0']],
  ];
  for (const [name, now, watch, unresolved, trace] of cases) {
    const history = repaired(watch, broken, now);
    assert.equal(unresolvedOperation(history) !== undefined, unresolved, name);
    assert.deepEqual(watchedValues(history), trace, name);
  }
});

test('a problem that comes back is traced to its first repair', () => {
  const returned = repaired(['/qty'], broken, '{"ok":true,"qty":2}', broken);
  assert.equal(unresolvedOperation(returned)?.run.candidate_id, 'c1');
  const solved = repaired(['/qty'], broken, '{"ok":true,"qty":2}', broken, '{"ok":true,"qty":0}');
  assert.equal(unresolvedOperation(solved), undefined);
  assert.deepEqual(watchedValues(solved), ['/qty\u3000-1 → 2 → -1 → 0']);
});

test('an unreadable result does not confirm a repair', () => {
  const first = measured(base, broken, version(1));
  const unread: BehaviorRun = { ...first, ...version(2), after: failed('unavailable'), status: 'unknown' };
  const drifted: BehaviorRun = { ...measured('{}', '{"qty":0}', version(2)), status: 'unstable_base' };
  for (const current of [unread, drifted]) {
    const history = historyOf([first, current], [record(1, judge('fix', { watch: ['/qty'] }))]);
    assert.equal(unresolvedOperation(history)?.decision.id, 'j1');
    assert.deepEqual(watchedValues(history), ['/qty\u3000-1 → 不明']);
  }
});

test('only a repair that still applies asks for a confirmation', () => {
  const runs = [measured(base, broken, version(1)), measured(base, broken, version(2))];
  const fix = record(1, judge('fix'));
  assert.ok(unresolvedOperation(historyOf(runs, [fix])));
  assert.equal(unresolvedOperation(historyOf(runs, [fix], 'decision-1')), undefined);
  for (const other of [record(1, judge('dismiss')), record(1, judge('fix'), 3), record(3, judge('fix'))]) {
    assert.equal(unresolvedOperation(historyOf(runs, [other])), undefined);
  }
  const otherOperation = measured(base, broken, { ...version(2), probe_id: 'other' });
  assert.equal(unresolvedOperation(historyOf([measured(base, broken), otherOperation], [fix])), undefined);
  const skipped: BehaviorRun = { ...otherOperation, input: undefined, after: undefined, status: 'skipped' };
  assert.equal(unresolvedOperation(historyOf([measured(base, broken), skipped], [fix])), undefined);
});

test('the watched values leave out other criteria and count the rest', () => {
  const values = '{"a":1,"b":1,"c":1,"d":1,"e":1}';
  const watched = watchedValues(repaired(['/e', '/d', '/c', '/b', '/a'], values, values));
  assert.deepEqual(watched, ['/a\u30001 → 1', '/b\u30001 → 1', '/c\u30001 → 1', 'ほか2項目']);
  const [first, second] = [
    measured(base, broken, version(1)),
    measured(base, broken, { ...version(2), scope: 'other' }),
  ];
  assert.deepEqual(
    watchedValues(historyOf([first, second], [record(1, judge('fix', { watch: ['/qty'] }))])),
    [],
  );
});

test('a retraction is shown with both reasons and readings', () => {
  const quote = '在庫を超える出庫を受け付ける';
  const history = repaired(['/qty'], broken, broken);
  const retraction = judge('dismiss', { reconsider: quote });
  const reading = '$["ok"]\u3000false → true / $["qty"]\u30000 → -1';
  assert.deepEqual(reconsideration(history, retraction), {
    previous: '残数を確認',
    then: reading,
    now: reading,
    quote,
    reason: '残数を確認',
  });
  assert.equal(reconsideration(history, judge('dismiss')), undefined);
  assert.equal(reconsideration(repaired(['/qty'], broken, '{"ok":true,"qty":0}'), retraction), undefined);

  const unread: BehaviorRun = { ...history.current, after: failed('unavailable'), status: 'unknown' };
  assert.match(reconsideration({ ...history, current: unread }, retraction)?.now ?? '', /候補は実行できず/);
  const same = repaired(undefined, base, base);
  assert.match(
    reconsideration(same, { ...retraction, responses: [] })?.now ?? '',
    /一致しました。 \{"ok":false,"qty":0\}$/,
  );
  assert.equal(reconsideration(same, { ...retraction, responses: [] })?.reason, '次の行動');
});

test('a worker sees the previous result of the same operation only', () => {
  const { current, earlier, fixes } = repaired(undefined, broken, '{"ok":true,"qty":0}');
  const view: unknown = JSON.parse(comparisonText({ current, earlier, fixes }));
  assert.deepEqual(view, {
    operation: '残数を超える出庫',
    input: '{"qty":2}',
    status: '同じ操作で原版と候補の出力が変わりました。',
    original: current.before,
    previous_edit: earlier[0]?.after,
    candidate: current.after,
  });
  const other = comparisonText({ current: { ...current, probe_id: 'other' }, earlier, fixes });
  assert.ok(!other.includes('previous_edit'));
});

test('a repair restarts only if it covers the whole change', () => {
  const history = repaired(undefined, broken, broken);
  const task = { reworks: 1, max_reworks: 3 };
  assert.equal(restorableRun(history)?.candidate_id, 'c1');
  assert.deepEqual(repairBases(task, history), ['current', 'original', 'previous']);

  const first = repaired(undefined, broken);
  const repeated = historyOf([measured(base, broken), measured(base, broken)], []);
  const otherScope = historyOf(
    [measured(base, broken), measured(base, broken, { ...version(2), scope: 'other' })],
    [],
  );
  for (const other of [first, repeated, otherScope])
    assert.deepEqual(repairBases(task, other), ['current', 'original']);

  const limits: Partial<Task>[] = [
    { reworks: 3 },
    { revision_paths: ['src/a.ts'] },
    { parts: [{}] },
    { merge: {} },
    { work_order: { trigger: 'plan' } },
    { guidance: '文言を直す' },
  ];
  for (const limit of limits) {
    assert.deepEqual(repairBases({ ...task, ...limit }, history), ['current'], JSON.stringify(limit));
  }
});

test('the pending repair starts from the chosen version', () => {
  const task: Pick<Task, 'stage' | 'repair' | 'behavior'> = {
    stage: 'implement',
    repair: '修正 1',
    behavior: [measured(base, broken)],
  };
  for (const repair_from of ['original', 'previous'] as const) {
    const judgment = judge('fix', { repair_from });
    assert.equal(startingPoint(task, judgment), repair_from);
    for (const change of [
      { stage: 'decide' as const },
      { repair: undefined },
      { behavior: [] },
      { guidance: '文言を直す' },
      { revision_paths: ['src/a.ts'] },
    ]) {
      assert.equal(startingPoint({ ...task, ...change }, judgment), undefined, JSON.stringify(change));
    }
  }
  assert.equal(startingPoint(task, undefined), undefined);
  assert.equal(startingPoint(task, judge('fix')), undefined);
  assert.equal(startingPoint(task, judge('fix', { repair_from: 'current' })), undefined);
});
