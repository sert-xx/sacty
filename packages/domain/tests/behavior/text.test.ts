import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalJson } from '@sacty/contracts/json';
import type { Reports } from '@sacty/contracts/policy';
import type { BehaviorRun } from '@sacty/contracts/task';

import { caption, comparisonReport, differences } from '../../src/behavior.js';
import { bindObservation, observerLenses, readyForDecision } from '../../src/policy.js';
import { failed, measured, runWith } from './support.js';

const edited = measured('{"qty":0}', '{"qty":-1}');
const skipped = runWith({ probe_id: 'probe', summary: '対象外', status: 'skipped' });
const unread: BehaviorRun = {
  ...edited,
  before: failed('timeout'),
  after: failed('unstable'),
  status: 'unknown',
};

test('the caption states what was measured', () => {
  const cases: [BehaviorRun, RegExp][] = [
    [runWith({}), /まだありません/],
    [skipped, /対象外/],
    [{ ...skipped, status: 'no_input' }, /取得できず/],
    [unread, /原版は時間切れ、候補は再実行で結果が変化。$/],
    [{ ...unread, after: undefined }, /揃っていません/],
    [{ ...edited, status: 'unstable_base' }, /単純に比較できません/],
    [measured('{}', '{}'), /一致しました。$/],
    [edited, /変わりました。$/],
    [{ ...edited, trend: 'returned' }, /変わりました。一度変わった結果が以前の値に戻りました。$/],
    [{ ...edited, trend: 'changed' }, /前の候補とも異なります。$/],
    [{ ...edited, trend: 'unchanged' }, /前の候補と同じ出力です。$/],
  ];
  for (const [run, expected] of cases) assert.match(caption(run), expected);
});

test('the shown differences are bounded and count the rest', () => {
  const run = measured('{"a":[1,null],"x":{},"y":2,"z":123}', '{"a":[2],"x":null,"y":3,"z":124}');
  assert.deepEqual(differences(run), [
    '$["a"][0]\u30001 → 2',
    '$["a"][1]\u3000null → （なし）',
    '$["x"]\u3000{} → null',
    'ほか2箇所',
  ]);
  assert.deepEqual(differences({ ...run, before: undefined }), []);
  assert.deepEqual(differences(unread), []);
});

test('values that look alike are not shown as equal', () => {
  const long = 'x'.repeat(80);
  const [row] = differences(measured(canonicalJson({ a: `${long}1` }), canonicalJson({ a: `${long}2` })));
  assert.equal(row, '$["a"]\u3000値が異なります（詳細は記録を参照）');
  const hidden = measured(canonicalJson({ a: 'paid' }), canonicalJson({ a: 'paid\u200b', 'b\u202e': 1 }));
  assert.deepEqual(differences(hidden), [
    '$["a"]\u3000"paid" → "paid\\u200b"',
    '$["b\\u202e"]\u3000（なし） → 1',
  ]);
});

test('every outcome gives one signal that a decision has to answer', () => {
  const long = measured(canonicalJson({ a: 'あ'.repeat(900) }), canonicalJson({ a: '\u202e'.repeat(900) }), {
    trend: 'returned',
  });
  for (const run of [edited, long, unread, skipped]) {
    const reports: Reports = { comparison: comparisonReport(run, 'target') };
    for (const lens of observerLenses()) {
      reports[lens] = bindObservation({ summary: '確認', signals: [] }, lens, 'target');
    }
    assert.ok(readyForDecision(reports, 'target'), run.status);
  }
  const { signals } = comparisonReport(edited, 'target');
  assert.match(signals['comparison-1']?.fact ?? '', /原版 \{"qty":0\} ／ 候補 \{"qty":-1\}$/);
  assert.match(signals['comparison-1']?.impact ?? '', /意図した結果か判断/);
  assert.match(comparisonReport(unread, 'target').signals['comparison-1']?.impact ?? '', /確認できません/);
});
