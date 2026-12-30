import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Service } from '@sacty/application/service';
import type { Config } from '@sacty/contracts/config';
import type { Artifact, Detail, SourceChange, Task, Withdrawal } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { detail, id, task } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

const config = {
  defaults: { orchestrator: 'lead' },
  projects: { app: { pages: { guide: {}, faq: {} } } },
} as unknown as Config;

function methods(shown: Detail): Partial<Service> {
  return { detail: async () => shown, current: async () => ({ config, revision: 0 }) };
}

const show = (shown: Detail): Promise<string> => output(['show', id], methods(shown));

function artifact(content: Partial<Artifact['content']>): Artifact {
  return {
    ref: `${id}@4`,
    base: 'b'.repeat(40),
    title: '出庫',
    request: '在庫を直す',
    from: ['source@1'],
    cited: { '@1': 'source@1' },
    content: { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [], ...content },
  };
}

test('the overview names the creator, the author of the issue and the next actions', async () => {
  const shown = detail({
    task: task({
      state: 'ready',
      stage: 'decide',
      created_by: { id: '0123456789abcdef', name: '山田', source: 'oidc' },
      issue_author: { id: '2', name: 'octo', source: 'github' },
      issue_url: 'https://github.com/example/app/issues/4',
      runs: 3,
      reworks: 1,
      usage: { input_tokens: 10, output_tokens: 20 },
      candidate: {
        id: 'c',
        digest: 'd'.repeat(64),
        paths: ['src/a'],
        added: 2,
        deleted: 1,
        summary: '下限を追加',
      },
      checks: [
        { command: ['true'], exit: 0, output: '成功した検査の詳細', truncated: false, duration_ms: 1 },
        {
          command: ['node', 'x'.repeat(400)],
          exit: 7,
          output: `最初\n${'中間の記録\n'.repeat(300)}\u001b[2J最後の原因`,
          truncated: true,
          duration_ms: 1,
        },
      ],
      revision_paths: ['src/a', 'src/c'],
    }),
    criteria: ['負にしない', '0 を表示する'],
    judgment: {
      verdict: 'pass',
      action: '条件どおり',
      responses: [
        { ref: 'scope-1', use: 'fix', reason: '直した' },
        { ref: 'earlier-1', use: 'keep', reason: '解消' },
        { ref: 'comparison-1', use: 'dismiss', reason: '意図した変更' },
      ],
    },
    revised: { summary: '修正依頼（r4）の後の変更', changed: ['src/a'], dropped: ['src/b'] },
    actions: ['accept', 'revise'],
  });
  const text = await show(shown);
  includes(text, [
    `出庫  ·  ready / decide  ·  r5\n${id}  ·  app@bbbbbbbbbbbb  ·  base / local\n`,
    '作成者　山田（01234567）\nIssue の著者　octo\n',
    'AI の総合判断 · 合格　条件どおり',
    '比較の判断　意図した変更',
    '指摘の採否　修正 1 / 見送り 0 / 確認 0',
    '以前の問題　解消と判断 1',
    '修正先　src/a、src/c',
    '試行 3 回　自動修正 1/2 回　入力 10 / 出力 20 トークン',
    '1. 負にしない\n2. 0 を表示する',
    '実装担当の報告（この版の作成時）　下限を追加\n変更 1 ファイル ＋2 −1  dddddddddddd',
    '変わったファイル　src/a\n差分から外れたファイル　src/b',
    'exit 7\n最初 中間の記録',
    '最後の原因',
    row('検証ログ', `logs ${id}`),
    '次の操作　accept / revise',
  ]);
  // A long log must not push the decision off the screen.
  assert.ok(text.split('\n').length < 40 && !text.includes('成功した検査の詳細') && !text.includes('\u001b'));
  assert.deepEqual(JSON.parse(await output(['-json', 'show', id], methods(shown))), shown);
});

test('only a person who logged in is shown with an identifier', async () => {
  const cases: [Task['created_by'], string][] = [
    [{ id: 'local', name: 'ローカル利用者', source: 'local' }, 'ローカル利用者'],
    [{ id: 'shared-token', name: '共有トークン', source: 'service' }, '共有トークン'],
    // A person can choose this name, but not appear as the shared token.
    [{ id: 'fedcba9876543210', name: '共有トークン', source: 'oidc' }, '共有トークン（fedcba98）'],
    [undefined, '記録なし'],
  ];
  for (const [creator, label] of cases) {
    includes(await show(detail({ task: task({ created_by: creator }) })), [`\n${row('作成者', label)}\n`]);
  }
});

test('dropped problems are shown before an approval', async () => {
  const withdrawal: Withdrawal = {
    decision: 2,
    digest: 'e'.repeat(64),
    example: '在庫 1、出庫 3',
    expected: '0',
    source: '負にしない',
    amended: true,
    reason: '対象外と判断',
    rejected: true,
  };
  const text = await show(detail({ withdrawn: Array.from({ length: 5 }, () => withdrawal) }));
  includes(text, [
    '注意　以前に直すと決めた問題を 5 件撤回しています。',
    '当時の根拠　負にしない（その後に条件の訂正あり）',
    'この撤回は無効です',
    row('残り 2 件と根拠', `decisions ${id}`),
  ]);
  assert.equal(text.split('問題例').length, 4);
});

test('an unfinished decision never looks like a result', async () => {
  const observing = task({ state: 'running', stage: 'observe' });
  includes(await show(detail({ task: observing, decision: { verdict: 'pending', missing: ['scope'] } })), [
    '観測 2/3　総合判断は未確定です。',
  ]);
  const measuring = { candidate_id: 'c', digest: 'd', scope: 's', binding: 'b', image: 'i' };
  includes(await show(detail({ task: task({ measuring }) })), [
    '操作の比較　未完了です。総合判断は未確定です。',
  ]);
});

test('a delivered result leads to the next request', async () => {
  const evidence = Array.from({ length: 6 }, (_, i) => ({
    source: i === 0 ? '@1' : 'src/a.ts',
    quote: `引用 ${i}`,
    fact: `事実 ${i}`,
    line: i + 1,
  }));
  const page = {
    title: '使い方',
    intro: '概要文',
    sections: [{ heading: '準備', paragraphs: ['一行目\n二行目'] }],
  };
  const shown = detail({
    task: task({ runs: 1 }),
    artifact: artifact({ answer: '原因は計算', evidence, page }),
  });
  const text = await show(shown);
  includes(text, [
    '調査結果　原因は計算',
    '段落　一行目\n    二行目',
    '根拠　事実 0\n  参照元 source@1:1　引用 0',
    '残りの根拠 2 件',
    '公開先　faq、guide\n',
    row('事前確認', `page-preview ${id} -target faq`),
    row('次の依頼', `create -project app -from ${id}@4 -title '…'`),
  ]);
  assert.ok(!text.includes('引用 4') && !text.includes('在庫を直す'));

  const pending = { target: 'guide', ref: `${id}@4`, revision: 4, preview: 'p', edition: '3' };
  const unsure = detail({ task: task({ page_pending: pending }), artifact: artifact({ page }) });
  const waiting = await show(unsure);
  includes(waiting, ['再送せず', `page-reconcile ${id} -rev 5 -page-id`]);
  assert.ok(!waiting.includes('page-preview'));
});

test('a lost reply to a publication leads to a reconciliation of the approved version', async () => {
  const running = task({
    state: 'publishing',
    stage: 'decide',
    github: 'example/app',
    candidate: {
      id: 'c',
      digest: 'd'.repeat(64),
      paths: ['src/a'],
      added: 2,
      deleted: 1,
      summary: '下限を追加',
    },
  });
  const problem = { code: 'publish_unconfirmed', message: '公開できたかを確認できません' };
  const open = { ...running, problem };
  const text = await show(detail({ task: open, actions: ['reconcile'] }));
  includes(text, [
    'publishing（公開の結果が未確認） / decide',
    '公開できたかを確認できません',
    '作り直さずに照合します',
    row('対象', '承認済みの差分 dddddddddddd', 'example/app'),
    row('照合', `reconcile ${id} -rev 5`),
  ]);
  assert.ok(!text.includes(`publish ${id}`) && !text.includes('GitHub に照会しています'));
  includes(await output(['list'], { list: async () => [open] }), ['publishing（公開の結果が未確認）']);

  // The same state without a problem may still be running, so no command is suggested yet.
  const waiting = await show(detail({ task: running, actions: ['reconcile'] }));
  includes(waiting, ['publishing / decide', 'GitHub に照会しています', '3分']);
  assert.ok(!waiting.includes('未確認') && !waiting.includes(`reconcile ${id}`));

  const approved = await show(detail({ task: { ...running, state: 'approved' }, actions: ['publish'] }));
  assert.ok(!approved.includes('照合'));
});

test('a stored task stays readable without the current settings', async () => {
  const outputs = [{ ref: `${id}@4`, kind: 'trial' as const, digest: 'd', title: '試作' }];
  const shown = detail({ task: task({ state: 'ready', outputs }) });
  includes(await show(shown), [row('最後に記録した試作', '試作', `artifact ${id}@4`), '試作から依頼']);
  const unreadable = { detail: async () => shown, current: () => Promise.reject(new Error('unavailable')) };
  const text = await output(['show', id], unreadable);
  assert.ok(text.includes('最後に記録した試作') && !text.includes('試作から依頼'));

  const [trial] = outputs;
  const held = task({ state: 'ready', outputs: [{ ...trial, withdrawn: true, holds: ['decision-1'] }] });
  includes(await show(detail({ task: held })), [
    'ready（納品停止中）',
    row('引き継ぎ停止中', `${id}@4`),
    row('停止の理由', `recall ${id} -ref decision-1`),
  ]);
});

test('newer sources are offered without replacing the used ones', async () => {
  const outline = { kind: 'research' as const, base: 'b', summary: '入力は保持', correction: '英数字のみ' };
  const compared = { status: 'compared' as const, before: outline, after: outline };
  const changes: SourceChange[] = [
    {
      ...compared,
      ref: 'A@1',
      latest: 'A@3',
      quotes: [
        {
          source: '@1',
          fact: '',
          quote: '旧要件',
          line: 3,
          condition: '前の条件',
          position: 'moved',
          new_line: 5,
        },
      ],
    },
    { ...compared, ref: 'C@1', latest: 'C@9', ancestor: true },
    { ref: 'B@2', latest: 'B@5', status: 'withdrawn' },
  ];
  const shown = detail({
    task: task({ input: { ...task().input, from: ['A@1', 'B@2'] } }),
    source_changes: changes,
  });
  const text = await show(shown);
  includes(text, [
    '引用時の条件「前の条件」　3 行目「旧要件」→ 5 行目へ移動',
    '補足　英数字のみ',
    'create -project app -from A@3 -from B@2 -title',
    'create -project app -from A@1 -from B@2 -from C@9 -title',
    '引用記録はありません',
    '新版の引き継ぎは停止中',
  ]);
  assert.ok(!text.includes('-from B@5') && text.split('create -project').length === 3);
});

test('the guidance of a task names its versions and decisions once', async () => {
  const commit = 'a'.repeat(40);
  const decision = { source: 'team/decisions/app/ui.md', text: '棚で数える', locked: false };
  const stage = { rules: [], skills: {}, knowledge: { ui: decision } };
  const version = { name: 'team', ref: commit, commit, digest: 'd', directory: 'guide' };
  const material = {
    digest: 'digest',
    stages: { plan: stage, implement: stage },
    versions: [version, { ...version, github: 'org/app', ref: 'refs/heads/main', stage: 'decide' as const }],
  };
  const snapshot = { snapshotContext: async () => material };
  const text = await output(['show', id, '-context'], snapshot);
  includes(text, [
    `${row('層 team', 'guide', '適用先は全工程')}\n${row('  Git の版', commit)}\n`,
    `${row('層 team', 'org/app/guide', '適用先はdecide のみ')}\n${row('  Git の版', `refs/heads/main → ${commit}`)}\n`,
    '\nteam/decisions/app/ui.md\n棚で数える\n',
  ]);
  assert.equal(text.split('棚で数える').length, 2);
  assert.deepEqual(JSON.parse(await output(['-json', 'show', id, '-context'], snapshot)), material);

  const compare = ['show', id, '-context', '-compare'];
  includes(await output(compare, { decisionChanges: async () => ({}) }), ['差はありません']);
  includes(await output(compare, { decisionChanges: async () => ({ added: ['a'], removed: ['b'] }) }), [
    '現在は対象外　b\n追加　a\n',
  ]);
  await refused(start(['show', id, '-compare']).done, /-context/);
  await refused(start(['show', 'unknown']).done, /タスク ID/);
});
