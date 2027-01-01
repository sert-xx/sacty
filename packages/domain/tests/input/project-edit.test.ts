import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateProjectEdit } from '../../src/input.js';

const base = 'a'.repeat(64);
const preview = 'b'.repeat(64);
const commit = 'c'.repeat(40);
const text = '# 在庫\nversion: 1\nname: 在庫管理\n';
const edit = { base, files: { project: text }, reason: '表示名を直す' };

test('a change has either new texts or an earlier version', () => {
  assert.deepEqual(validateProjectEdit({ ...edit, restore: '', reason: ' 表示名を直す ', preview: '' }), edit);
  const both = { ...edit, files: { project: text, repositories: 'repositories: {}\n' }, preview };
  assert.deepEqual(validateProjectEdit(both), both);
  const restore = { base, restore: commit, reason: '以前の対象に戻す' };
  assert.deepEqual(validateProjectEdit({ ...restore, files: {} }), restore);

  for (const change of [{ files: undefined }, { files: {} }, { restore: commit }]) {
    assert.throws(() => validateProjectEdit({ ...edit, ...change }), /一方だけ/);
  }
});

test('nobody can state who asks for a change or where it goes', () => {
  const person = { id: 'someone', name: 'someone', source: 'oidc' };
  for (const extra of [
    { by: person },
    { created_by: person },
    { requested_by: [person] },
    { url: 'https://github.com/example/other' },
    { branch: 'main' },
    { project: 'other' },
    { files: { project: text, 'README.md': text } },
    { files: { project: text, repositories: null } },
  ]) {
    assert.throws(() => validateProjectEdit({ ...edit, ...extra }), /項目と値の形式/, JSON.stringify(extra));
  }
});

test('every wrong value has its own explanation', () => {
  const cases: [object, RegExp][] = [
    [{ base: commit }, /元にした設定の版/],
    [{ files: undefined, restore: 'main' }, /履歴に表示されたコミット/],
    [{ files: { project: ' \n' } }, /sacty\.project\.yaml は、48 KiB/],
    [{ files: { repositories: 'a\0b' } }, /repositories\.yaml は、48 KiB/],
    [{ files: { project: '長'.repeat(16 * 1024 + 1) } }, /48 KiB/],
    [{ reason: ' ' }, /240文字/],
    [{ reason: '改\n行' }, /240文字/],
    [{ reason: '長'.repeat(241) }, /240文字/],
    [{ preview: 'x' }, /確認値/],
  ];
  for (const [change, expected] of cases) {
    assert.throws(() => validateProjectEdit({ ...edit, ...change }), expected, JSON.stringify(change));
  }
});

test('a credential is refused before it reaches Git, and no error repeats it', () => {
  const leak = 'https://synthetic@github.com/example/shop';
  for (const change of [
    { files: { repositories: `repositories:\n  shop:\n    repository: ${leak}\n` } },
    { files: { project: `${text}token: synthetic\n` } },
    { reason: `${leak} を使う` },
  ]) {
    assert.throws(
      () => validateProjectEdit({ ...edit, ...change }),
      (error) =>
        error instanceof Error &&
        error.message.includes('認証情報と見られる値') &&
        !String(error.stack).includes('synthetic'),
    );
  }
});
