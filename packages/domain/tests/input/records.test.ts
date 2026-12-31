import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  validateContextEdit,
  validateFeedback,
  validateKnowledgeRequest,
  validateLearnRequest,
  validateLookup,
} from '../../src/input.js';

const preview = 'a'.repeat(64);

test('a lookup is either a search or one record', () => {
  assert.deepEqual(validateLookup({}), {});
  assert.deepEqual(validateLookup({ ref: '', query: ' 残数 ', offset: 30, diff: false }), {
    query: '残数',
    offset: 30,
  });
  assert.deepEqual(validateLookup({ ref: 'check-3-1', query: ' ', offset: 0, diff: true }), {
    ref: 'check-3-1',
    diff: true,
  });
  const cases: [object, RegExp][] = [
    [{ ref: 'request', query: '残数' }, /一方だけ/],
    [{ ref: 'request', offset: 1 }, /一方だけ/],
    [{ diff: true }, /原典の番号/],
    [{ ref: 'a\nb' }, /原典の番号/],
    [{ ref: 'a'.repeat(129) }, /原典の番号/],
    [{ query: '長'.repeat(301) }, /300文字/],
    [{ offset: -1 }, /0以上/],
    [{ task: 'x' }, /項目と値/],
  ];
  for (const [lookup, expected] of cases) assert.throws(() => validateLookup(lookup), expected);
});

test('feedback needs a version, a record, a kind and a reason', () => {
  const feedback = { revision: 4, ref: 'decision-1', mode: 'reject', reason: '前提が違う' };
  assert.deepEqual(validateFeedback({ ...feedback, reason: ' 前提が違う ' }), feedback);
  const cases: [object, RegExp][] = [
    [{ revision: 0 }, /タスクの版/],
    [{ ref: '' }, /原典の番号/],
    [{ mode: 'approve' }, /watch、withdraw、reject、clear/],
    [{ mode: '' }, /watch、withdraw、reject、clear/],
    [{ reason: ' ' }, /480文字/],
    [{ reason: '改\n行' }, /480文字/],
    [{ created_by: 'x' }, /項目と値/],
  ];
  for (const [change, expected] of cases) {
    assert.throws(() => validateFeedback({ ...feedback, ...change }), expected);
  }
});

test('a lesson starts from one record', () => {
  assert.deepEqual(validateLearnRequest({ revision: 4, ref: 'check-3-1', note: ' ' }), {
    revision: 4,
    ref: 'check-3-1',
  });
  const shown = { revision: 4, ref: 'check-3-1', recipients: [{ provider: 'codex', auth: 'subscription' }] };
  assert.deepEqual(validateLearnRequest(shown), shown);
  assert.throws(
    () => validateLearnRequest({ ...shown, recipients: [{ provider: 'other', auth: 'subscription' }] }),
    /AI の送信先/,
  );
  assert.throws(() => validateLearnRequest({ revision: 4, ref: '' }), /原典の番号/);
  assert.throws(() => validateLearnRequest({ revision: 4, ref: 'check-3-1', note: '改\n行' }), /480文字/);
  assert.throws(() => validateLearnRequest({ revision: 4, ref: 'check-3-1', from: ['x'] }), /項目と値/);
});

test('a proposal is either a lesson or a complete decision', () => {
  const lesson = { revision: 4, layer: 'team', name: 'stock-limits' };
  const decision = { ...lesson, ref: 'amend-4', when: '残数を扱うとき', rule: '負の数は 0 とする' };
  assert.deepEqual(validateKnowledgeRequest({ ...lesson, ref: '', when: '', rule: '', preview: '' }), lesson);
  assert.deepEqual(validateKnowledgeRequest({ ...decision, preview }), { ...decision, preview });
  for (const part of [{ ref: 'amend-4' }, { when: '場面' }, { rule: '決定' }]) {
    assert.throws(() => validateKnowledgeRequest({ ...lesson, ...part }), /原典を選び/);
  }
  assert.throws(() => validateKnowledgeRequest({ ...decision, when: '長'.repeat(91) }), /90文字/);
  assert.throws(() => validateKnowledgeRequest({ ...lesson, name: '../rules' }), /拡張子を除いた名前/);
  assert.throws(() => validateKnowledgeRequest({ ...lesson, repository: 'a/b' }), /項目と値/);
  // Taking it for a missing preview would only repeat the check.
  assert.throws(() => validateKnowledgeRequest({ ...lesson, preview: preview.slice(1) }), /確認値/);
});

test('an edited document keeps its exact text', () => {
  const edit = {
    profile: 'app',
    layer: 'team',
    commit: 'b'.repeat(40),
    file: 'rules/limits.md',
    text: '\n# 残数\n\n負の数にしない\n',
  };
  assert.deepEqual(validateContextEdit({ ...edit, issue: 0, preview: '' }), edit);
  assert.deepEqual(validateContextEdit({ ...edit, issue: 7, preview }), { ...edit, issue: 7, preview });
  const cases: [object, RegExp][] = [
    [{ profile: '' }, /登録済みの名前/],
    [{ commit: 'main' }, /コミット/],
    [{ file: '/rules.md' }, /相対パス/],
    [{ file: '../rules.md' }, /相対パス/],
    [{ text: ' \n' }, /48 KiB/],
    [{ text: '長'.repeat(16 * 1024 + 1) }, /48 KiB/],
    [{ text: 'a\0b' }, /48 KiB/],
    [{ issue: -1 }, /Issue 番号/],
    [{ preview: 'x' }, /確認値/],
    [{ path: '/srv/rules' }, /項目と値/],
  ];
  for (const [change, expected] of cases) {
    assert.throws(() => validateContextEdit({ ...edit, ...change }), expected);
  }
});
