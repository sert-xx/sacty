import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DecisionRecord, Judgment, Reports } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';

import { pullRequestBody } from '../../src/github/text.js';
import type { Ruling } from '../../src/github/text.js';
import { createTask, createVersion, taskId } from './support.js';

function render(overrides: Partial<Task>, ruling?: Ruling): string {
  const task = createTask(createVersion(), overrides);
  assert.ok(task.candidate);
  return pullRequestBody(task, task.candidate, ruling);
}

function createRuling(judgment: Partial<Judgment>, reports: Reports = {}, notes: Partial<Ruling> = {}): Ruling {
  const record: DecisionRecord = {
    id: 'e'.repeat(32),
    candidate_id: 'c'.repeat(32),
    digest: 'd3',
    inputs: '',
    reports,
    judgment: { verdict: 'pass', action: '条件どおり', responses: [], ...judgment },
  };
  return { record, withdrawals: 0, ...notes };
}

const decided = { agent_names: { decide: 'lead' } };

test('executed checks are separate from opinions and from the note of the author', () => {
  for (const [demo, label] of [
    [false, 'AI レビュー'],
    [true, 'デモのレビュー'],
  ] as const) {
    const text = render({ demo });
    const [checks = '', review = ''] = text.split(`\n## ${label}\n`);
    assert.match(checks, /## 検証コマンド\n\n- `node --test` · 終了コード 0\n/);
    assert.doesNotMatch(checks, /条件を満たす|残数を修正/);
    assert.match(review, /- acceptance · 条件を満たす/);
    assert.match(review, /<summary>実装担当のメモ（検証前）<\/summary>\n\n残数を修正\n\n<\/details>/);
    assert.equal(text.includes('合成サンプル'), demo);
    assert.doesNotMatch(text, /local-output/);
  }
});

test('only a pull request that awaits its approval says that the merge gives it', () => {
  const notice = /^> この PR は、人が差分を承認する前に作成しました。.*承認する場合だけマージしてください。/;
  const text = render({ pr_first: true });
  assert.match(text, notice);
  // Apart from the notice, the text is the same.
  assert.equal(text.slice(text.indexOf('## 変更内容')), render({}));
  assert.doesNotMatch(render({}), /承認/);
});

test('a pull request that can be revised says first which version its text describes', () => {
  const task = createTask(createVersion(), { pr_first: true });
  const [notice = ''] = render({ pr_first: true }).split('## 変更内容');
  assert.ok(notice.includes(`最初のコミットの版（差分 \`${task.candidate?.digest.slice(0, 12)}\`）だけ`));
  assert.match(notice, /この説明は書き換えません。2 件目以降のコミットがある場合は、/);
  assert.ok(notice.includes(`\`show ${taskId}\``));
});

test('the current criteria are listed and programs in arguments are left out', () => {
  const check = { exit: 0, output: '', truncated: false, duration_ms: 1 };
  const input = { ...createTask(createVersion()).input, criteria: ['初出順', '重複をまとめる'] };
  const text = render({
    input,
    amendments: [{ number: 1, revision: 21, before: '初出順', after: '最新順' }],
    checks: [
      { ...check, command: ['node', '-e', 'const localData = 43;\nconsole.log(localData)'] },
      { ...check, command: ['npm', 'test', '--workspace', '@sample/app'] },
    ],
  });
  assert.match(text, /\n条件の訂正（r21）を反映しています。\n/);
  assert.match(text, /- 最新順\n- 重複をまとめる\n/);
  assert.match(text, /- `node …` · 終了コード 0\n- `npm test --workspace @sample\/app` · 終了コード 0\n/);
  assert.ok(text.includes(`\`logs ${taskId}\``));
  assert.doesNotMatch(text, /初出順|localData/);
});

test('text from a task cannot notify a person, close an issue or add markup', () => {
  const input = {
    ...createTask(createVersion()).input,
    title: 'closes #7 @team &commat;team',
    criteria: ['</details> <!-- [x](https://example.com)', 'closes https://github.com/sample/other/issues/7'],
  };
  const text = render({ input });
  assert.doesNotMatch(text, /https:\/\//);
  assert.match(text, /関連 Issue #1\n/);
  assert.equal(text.match(/#\d/g)?.length, 1);
  assert.doesNotMatch(text, /@|&|<!--|\]\(/);
  assert.equal(text.match(/<\/details>/g)?.length, 1);
});

test('a decision cites its observations and keeps measurements private', () => {
  const signal = { file: 'src/stock.ts', line: 3, fact: '@fake に通知する提案', impact: '', uncertainty: '' };
  const measured = { ...signal, file: '', line: 0, fact: 'local-reading' };
  const text = render(
    decided,
    createRuling(
      {
        responses: [
          { ref: 'scope-1', use: 'dismiss', reason: '依頼外 </details>' },
          { ref: 'comparison-1', use: 'dismiss', reason: '意図した変更' },
        ],
      },
      {
        scope: { lens: 'scope', digest: 'd3', summary: 'local-summary', signals: { 'scope-1': signal } },
        comparison: {
          lens: 'comparison',
          digest: 'd3',
          summary: 'local-operation',
          signals: { 'comparison-1': measured },
        },
      },
    ),
  );
  assert.match(text, /## AI の総合判断\n\n条件どおり\n/);
  assert.match(text, /（2 件）/);
  assert.match(text, /- `src\/stock\.ts:3` ＠fake に通知する提案\u3000依頼外 ＜\/details＞\n/);
  assert.match(text, /- 操作の比較\u3000意図した変更\n/);
  assert.doesNotMatch(text, /local-|:0`/);
});

test('earlier problems are counted without quoting them', () => {
  const signal = { file: 'decision-1', line: 1, fact: 'local-example', impact: '', uncertainty: '' };
  const reports: Reports = {
    earlier: {
      lens: 'earlier',
      digest: 'd3',
      summary: 'local-summary',
      signals: { 'earlier-1': signal, 'earlier-2': signal },
    },
  };
  const responses: Judgment['responses'] = [
    { ref: 'earlier-1', use: 'dismiss', reason: 'local-reason' },
    { ref: 'earlier-2', use: 'keep', reason: 'local-reason' },
  ];
  const text = render(decided, createRuling({ responses }, reports, { withdrawals: 1 }));
  const [visible = ''] = text.split('<details>');
  assert.match(visible, /1 件撤回しています/);
  assert.ok(visible.includes(`\`decisions ${taskId}\``));
  assert.match(visible, /1 件は、この版で解消/);
  assert.doesNotMatch(text, /local-|decision-1|観測に対する判断/);
});

test('an unconfirmed comparison is separate from a withdrawal', () => {
  const comparison = '同じ操作で原版と候補の出力は一致しました。';
  const plain = render(decided, createRuling({}, {}, { comparison }));
  assert.ok(plain.includes(`操作の比較\u3000${comparison}`));
  assert.doesNotMatch(plain, /撤回|確認できていません/);
  const quoted = render(decided, createRuling({ reconsider: 'local-quote' }, {}, { comparison }));
  assert.match(quoted, /以前の指摘の解消を確認できていません/);
  assert.doesNotMatch(quoted, /撤回|local-/);
});
