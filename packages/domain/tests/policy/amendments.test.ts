import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Amendment, Amendments } from '@sacty/contracts/policy';

import { amendmentRevision, amendmentTarget, applyAmendments } from '../../src/policy.js';

const original = ['初出順', '重複を除く', '日英対応', '空配列を受け付ける', '入力は読み取り専用'];
const changes: Amendments = [
  { revision: 10, number: 6, after: '空白を区別' },
  { revision: 14, number: 1, before: '初出順', after: '新しい順' },
  { revision: 19, number: 1, before: '新しい順', after: '初出順' },
];

test('amendments reconstruct the current criteria', () => {
  assert.deepEqual(applyAmendments(changes, original), [...original, '空白を区別']);
  assert.equal(applyAmendments(changes.slice(0, 2), original)[0], '新しい順');
  assert.equal(original.length, 5);
  assert.equal(amendmentRevision(changes), 19);
});

test('without amendments the original criteria apply', () => {
  assert.deepEqual(applyAmendments(undefined, original), original);
  assert.deepEqual(applyAmendments([], []), []);
  assert.equal(amendmentRevision(undefined), 0);
  assert.equal(amendmentTarget(undefined, 'v1'), 'v1');
  assert.equal(amendmentTarget([], 'v1'), 'v1');
});

test('a return to the same words does not reuse an old judgment', () => {
  const targets = [0, 1, 2, 3].map((count) => amendmentTarget(changes.slice(0, count), 'v1'));
  assert.equal(new Set(targets).size, 4);
  assert.notEqual(amendmentTarget(changes, 'v1'), amendmentTarget(changes, 'v2'));
  assert.equal(amendmentTarget(changes, 'v1'), amendmentTarget(structuredClone(changes), 'v1'));
});

test('an amendment names the exact criterion it changes', () => {
  const amend = (revision: number, number: number, before: string, after: string): Amendment => ({
    revision,
    number,
    before,
    after,
  });
  for (const change of [
    amend(19, 7, '', '重複した版'),
    amend(9, 7, '', '順序の逆転'),
    amend(20, 1, '新しい順', '古い条件への変更'),
    amend(20, 6, '空白を区別', '初出順'),
    amend(20, 7, '前提', '追加のはず'),
    amend(20, 0, '', '無効な番号'),
    amend(20, 8, '', '飛び番'),
    amend(20, 7, '', ' '),
    amend(20, 7, '', ' 複製'),
    amend(20, 7, '', 'あ'.repeat(141)),
  ]) {
    assert.throws(() => applyAmendments([...changes, change], original), Error, JSON.stringify(change));
  }
  const unknown = { revision: 1, number: 6, after: '追加', approved: true };
  assert.throws(() => applyAmendments([unknown], original), /形式/);
});
