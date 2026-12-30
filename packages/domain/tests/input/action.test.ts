import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Brief } from '@sacty/contracts/policy';
import { ActionKind } from '@sacty/contracts/task';

import { validateAction } from '../../src/input.js';

const brief: Brief = {
  goal: '件数を表示する',
  criteria: ['空なら 0 件を返す'],
  approach: ['検索結果から数える'],
  excludes: [],
  question: '',
};

/** The least that each action has to state. */
const least: Record<ActionKind, object> = {
  pause: {},
  resume: {},
  cancel: {},
  approve: {},
  revise: { note: '負の値を直す' },
  accept: {},
  publish: {},
  reconcile: {},
  cleanup: {},
  retry: {},
  answer: { note: '含めない' },
  recheck: {},
  redirect: { mode: 'ask' },
  amend: { criterion: '負の数は 0 とする' },
  replan: { note: '画面を先に作る' },
};
const kinds = Object.values(ActionKind);

test('every action needs only its own fields', () => {
  for (const kind of kinds) {
    const action = { kind, revision: 3, ...least[kind] };
    assert.deepEqual(validateAction(action), action);
    // Forms send the fields that they do not use as empty.
    const form = { ...action, implement_now: false, implement_if_needed: false, replace: 0, brief: undefined };
    assert.deepEqual(validateAction({ note: '', ...form }), action, kind);
  }
});

test('a field of one action is refused in every other', () => {
  const fields: [ActionKind, object][] = [
    ['redirect', { mode: 'research' }],
    ['approve', { brief }],
    ['revise', { revision_paths: ['src/a.ts'] }],
    ['amend', { criterion: '条件' }],
    ['amend', { replace: 1 }],
    ['amend', { implement_now: true }],
    ['amend', { implement_if_needed: true }],
  ];
  for (const [owner, field] of fields) {
    for (const kind of kinds) {
      const action = { kind, revision: 3, ...least[kind], ...field };
      if (kind === owner) assert.deepEqual(validateAction(action), action);
      else assert.throws(() => validateAction(action), /でだけ指定できます/, `${owner} in ${kind}`);
    }
  }
});

test('a decision names the version that the person has seen', () => {
  for (const revision of [0, -1]) {
    assert.throws(() => validateAction({ kind: 'accept', revision }), /タスクの版/);
  }
  for (const revision of [undefined, '3', 1.5, null]) {
    assert.throws(() => validateAction({ kind: 'accept', revision }), /項目と値/);
  }
});

test('nobody can state who decides or what runs', () => {
  for (const field of ['created_by', 'actor', 'command', 'state', 'checks']) {
    assert.throws(
      () => validateAction({ kind: 'accept', revision: 3, [field]: 'x' }),
      /依頼者や実行するコマンドは指定できません/,
    );
  }
  assert.throws(() => validateAction({ kind: 'merge', revision: 3 }), /操作は pause、/);
});

test('a note is trimmed, limited and required where it is the decision', () => {
  const approval = validateAction({ kind: 'approve', revision: 3, note: ' はい\n次の版で ' });
  assert.equal(approval.note, 'はい\n次の版で');
  for (const kind of ['revise', 'replan', 'answer']) {
    assert.throws(() => validateAction({ kind, revision: 3, note: ' \n' }), /理由または回答/, kind);
  }
  for (const kind of ['amend', 'recheck'] as const) {
    assert.throws(
      () => validateAction({ kind, revision: 3, ...least[kind], note: '補足' }),
      /補足を付けられません/,
      kind,
    );
  }
  for (const note of ['長'.repeat(1201), 'a\0b', 'a\ud800']) {
    assert.throws(() => validateAction({ kind: 'pause', revision: 3, note }), /1,200文字/);
  }
});

test('a redirection states a kind that starts no change', () => {
  for (const mode of [undefined, '', 'quick', 'auto', 'prepare', 'other']) {
    assert.throws(() => validateAction({ kind: 'redirect', revision: 3, mode }), /訂正後の種類/, mode);
  }
  assert.equal(validateAction({ kind: 'redirect', revision: 3, mode: 'plan' }).mode, 'plan');
});

test('an edited proposal follows the rules of a proposal', () => {
  const edited = { ...brief, criteria: ['一', '一'] };
  assert.throws(() => validateAction({ kind: 'approve', revision: 3, brief: edited }), /重複のない/);
  const extended = { ...brief, approved_by: 'x' };
  assert.throws(() => validateAction({ kind: 'approve', revision: 3, brief: extended }), /項目と値/);
});

test('an empty or repeated selection of files is ambiguous', () => {
  for (const revision_paths of [[], ['a.ts', 'a.ts']]) {
    const action = { kind: 'revise', revision: 3, note: '修正', revision_paths };
    assert.throws(() => validateAction(action), /重複せず選択/);
  }
});

test('an amendment states one sentence and at most one time to implement it', () => {
  const amend = { kind: 'amend', revision: 3, criterion: ' 新しい条件 ', replace: 2, implement_now: true };
  assert.deepEqual(validateAction(amend), { ...amend, criterion: '新しい条件' });
  for (const change of [
    { criterion: '' },
    { criterion: '改\n行' },
    { criterion: '長'.repeat(141) },
    { replace: -1 },
  ]) {
    assert.throws(() => validateAction({ ...amend, ...change }), /140文字以内の一文/);
  }
  assert.throws(() => validateAction({ ...amend, implement_if_needed: true }), /一方を選んで/);
});
