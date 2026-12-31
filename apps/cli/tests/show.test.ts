import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Service } from '@sacty/application/service';
import type { Config } from '@sacty/contracts/config';
import type { Artifact, Detail, SourceChange, Task, Withdrawal } from '@sacty/contracts/task';
import { lastExchange } from '@sacty/domain/task';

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

test('the overview names what was fixed for a registered project', async () => {
  const definition = { url: 'https://github.com/example/context.git', commit: 'c'.repeat(40), digest: 'd' };
  const { input } = task();
  const survey = { commit: 'b', files: 1, bytes: 1, tests: 1 };
  const image = { reference: 'web:dev', id: 'sha256:1234' };
  const environment = { name: 'web', reason: '版が一致', image: image.reference, survey, resolved: image };
  const developed = task({
    definition,
    github: 'example/warehouse',
    input: { ...input, target: 'web' },
    created_by: { id: 'local', name: 'ローカル利用者', source: 'local' },
    issue_author: { id: '2', name: 'octo', source: 'github' },
    environment: { ...environment, method: 'rule' },
  });
  includes(await show(detail({ task: developed, artifact: artifact({}) })), [
    '作成者　ローカル利用者\nIssue の著者　octo\n',
    '定義の Git の版　https://github.com/example/context.git@cccccccccccc\n作業対象　web　example/warehouse　main@',
    '作業環境 web　版が一致　web:dev\n  選び方　登録内容と調査結果から決定\n  固定した実体　sha256:1234\n',
    `create -project app -target web -from ${id}@4 -title '…'`,
  ]);

  const consulted = task({ definition, base_image: image, runs: 1 });
  includes(await show(detail({ task: consulted, artifact: artifact({}) })), [
    '作業対象　なし（コードは取得しません）\n基本の作業環境　web:dev　固定した実体 sha256:1234\n',
    '-target で対象を加える　名前は projects app',
  ]);

  const earlier = await show(detail({ task: task({ runs: 1 }) }));
  includes(earlier, ['イメージの実体は記録されていません']);
  assert.ok(!earlier.includes('定義の Git の版') && !earlier.includes('作業対象'));
});

test('a failure on the base is named without its command and output', async () => {
  const survey = { commit: 'b', files: 1, bytes: 1, tests: 1 };
  const checks = [
    { command: ['true'], exit: 0, output: '', truncated: false, duration_ms: 1 },
    { command: ['private-command'], exit: 7, output: 'private-log', truncated: false, duration_ms: 1 },
  ];
  const held = (passed: boolean): Detail => {
    const baseline = { owner: id, key: 'k', checks: passed ? checks.slice(0, 1) : checks, passed };
    const environment = { name: 'web', reason: '版が一致', image: 'web:dev', survey, baseline };
    return detail({ task: task({ state: 'blocked', stage: 'verify', environment }), actions: ['retry'] });
  };
  const record = `-json show ${id} の task.environment.baseline.checks`;

  const failed = held(false);
  const logs = await output(['logs', id], { get: async () => failed.task, comparisons: async () => [] });
  includes(logs, ['この版の検証記録はありません。\n', row('変更前の検証', record)]);
  const text = await show(failed);
  includes(text, [
    `変更前の検証\u3000変更前から失敗あり\u30002 件（記録 ${id}）\n  検証 2\u3000終了コード 7 で失敗\n`,
    row('  コマンドと出力', record),
    '次の操作　retry',
  ]);
  for (const shown of [logs, text]) assert.doesNotMatch(shown, /private-/);
  // The path that both texts name leads to the whole record.
  const { task: stored } = JSON.parse(await output(['-json', 'show', id], methods(failed))) as Detail;
  assert.deepEqual(stored.environment?.baseline?.checks, checks);

  const passing = await show(held(true));
  assert.ok(passing.includes('変更前の検証　合格　1 件') && !passing.includes(record));
});

test('a proposal that cannot be approved leads to a new request for the change', async () => {
  const definition = { url: 'https://github.com/example/context.git', commit: 'c'.repeat(40), digest: 'd' };
  const output = { ref: `${id}@4`, kind: 'plan' as const, digest: 'd', title: '提案' };
  const { input } = task();
  const proposed = task({
    state: 'proposal',
    definition,
    input: { ...input, target: 'web' },
    outputs: [output],
  });
  const actions: Detail['actions'] = ['cancel', 'redirect'];
  const reason = 'この提案は承認できません';
  const command = `create -project app -target web -mode plan -from ${id}@4 -title '…'`;
  const text = await show(detail({ task: proposed, actions }));
  includes(text, ['次の操作　cancel / redirect\n', reason, row('開発に進める', command)]);
  assert.ok(!text.includes('-target で対象を加える'));

  const untargeted = await show(detail({ task: { ...proposed, input }, actions }));
  includes(untargeted, [`create -project app -mode plan -from ${id}@4`, '-target で対象を加える']);

  // A stopped source would only be refused again.
  const held = { ...proposed, outputs: [{ ...output, withdrawn: true }] };
  for (const parts of [{ task: held }, { task: proposed, source_warning: '停止中' }]) {
    const stopped = await show(detail({ ...parts, actions }));
    assert.ok(stopped.includes(reason) && !stopped.includes('-mode plan'));
  }

  const approvable = await show(detail({ task: proposed, actions: ['approve', 'cancel', 'redirect'] }));
  const unregistered = await show(detail({ task: { ...proposed, definition: undefined }, actions }));
  for (const other of [approvable, unregistered]) {
    assert.ok(!other.includes(reason) && !other.includes('-mode plan'));
  }
});

test('unmet work is listed in full with the way to answer, also beside a result', async () => {
  const items = Array.from({ length: 3 }, (_, i) => ({
    feature: `照会 ${i}`,
    reason: '最新の数が条件に必要',
    done: i === 0 ? '表の合計は 12' : '',
    remaining: `棚 ${i} の在庫を確かめる`,
  }));
  const problem = { code: 'unmet', message: '短くした一覧' };
  const held = task({ state: 'blocked', unmet: { id: 'u', stage: 'respond', items }, problem });
  for (const parts of [{}, { artifact: artifact({ answer: '途中の回答' }) }]) {
    const text = await show(detail({ task: held, actions: ['answer', 'cancel'], ...parts }));
    includes(text, [
      '未実施　照会 0\n  残る作業　棚 0 の在庫を確かめる\n  必要な理由　最新の数が条件に必要\n  分かったこと（未検証）　表の合計は 12\n',
      '  残る作業　棚 2 の在庫を確かめる\n',
      row('回答', `answer ${id} -rev 5 -note '…'`),
    ]);
    assert.ok(!text.includes('短くした一覧') && text.split('分かったこと').length === 2);
  }

  const cleaning = await show(detail({ task: held, actions: ['cleanup'] }));
  assert.ok(cleaning.includes('未実施　照会 0') && !cleaning.includes(`answer ${id}`));

  const answers = { 'unmet-00000005': { question: '在庫は', answer: '12 個だった', revision: 6 } };
  const settled = await show(detail({ task: task({ answers }) }));
  includes(settled, ['未実施の作業への回答　r6　12 個だった\n  問い　在庫は\n']);
  assert.ok(!settled.includes('納品や承認に進めません'));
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

test('a version that the checks say nothing about is shown before the approval', async () => {
  const note = '環境 web に登録した版が合いません。src/a: node <21（package.json）に対して登録は 22.14.0。';
  const checks = [{ command: ['true'], exit: 0, output: '', truncated: false, duration_ms: 1 }];
  const ready = task({ state: 'ready', stage: 'decide', checks, check_notes: [note] });
  const text = await show(detail({ task: ready, actions: ['accept', 'revise'] }));
  const shown = text.indexOf(row('検証時の注意', note));
  assert.ok(shown >= 0 && shown < text.indexOf('次の操作　accept / revise'), text);
});

test('an approval names the shown version and counts only the cautions that apply to it', async () => {
  const candidate = {
    id: 'c',
    digest: 'd'.repeat(64),
    paths: ['src/a', 'test/a.test.ts'],
    added: 2,
    deleted: 1,
    summary: '下限を追加',
  };
  const run = { candidate_id: 'c', digest: 'd', scope: 's', binding: 'b', image: 'i' };
  const ready = task({ state: 'ready', stage: 'decide', candidate });
  const actions: Detail['actions'] = ['accept', 'revise'];
  const command = row('承認', `accept ${id} -rev 5`, '差分 dddddddddddd だけを承認し、PR は作成しません');

  const plain = await show(detail({ task: ready, actions }));
  includes(plain, [`${row('次の操作', 'accept / revise')}\n${command}\n`]);
  assert.ok(!plain.includes('承認の前に確認'));

  const noted = {
    ...ready,
    check_notes: ['版が合いません', '1 件がスキップされました'],
    behavior: [
      { ...run, id: 'old', status: 'unknown' as const },
      { ...run, id: 'now', status: 'no_input' as const },
    ],
    answers: {
      'unmet-00000003': { question: '在庫は', answer: '12 個', revision: 4 },
      'decision-00000004': { question: '下限は', answer: '0', revision: 5 },
    },
  };
  const shown = detail({
    task: noted,
    actions,
    comparisons: [{ check: 1 }, { check: 2, rows: [{ input: '1', before: '0', after: '0' }] }],
    test_edits: [{ file: 'test/a.test.ts', line: 3, ref: 'check-4-1' }],
    current_behavior_id: 'now',
  });
  const cautions = [
    '検証時の注意 2 件',
    '比較できなかった検証 1 件',
    '失敗ログに出たテスト行の変更 1 件',
    '未実施の作業への回答 1 件',
    '操作の比較が未確認',
  ];
  const summary = row('承認の前に確認', `${cautions.join(' / ')}（内容は上）`);
  includes(await show(shown), [`${summary}\n${command}\n`]);

  // Neither an approved version nor one whose sources are stopped can be approved now.
  for (const parts of [
    { task: { ...noted, state: 'approved' as const }, actions: ['revise'] as Detail['actions'] },
    { source_warning: '停止中' },
  ]) {
    const text = await show({ ...shown, ...parts });
    assert.ok(!text.includes('承認の前に確認') && !text.includes(`accept ${id}`));
  }
});

const event = (revision: number, kind: string, text: string) => ({ revision, at: 0, kind, detail: text });
const repaired = {
  id: 'c',
  digest: 'd'.repeat(64),
  paths: ['src/a'],
  added: 2,
  deleted: 1,
  summary: '検証を直しました',
};
/** A version that can be accepted, with the selection that the service adds to the history. */
const revisedDetail = (history: Detail['history'], parts: Partial<Task> = {}): Detail => {
  const ready = task({ state: 'ready', stage: 'decide', candidate: repaired, ...parts });
  const exchange = lastExchange(history, ready);
  return detail({ task: ready, history, actions: ['accept', 'revise'], ...(exchange && { exchange }) });
};

test('an approval says that nobody has looked outside of the fetched paths', async () => {
  const limits = { source_paths: ['src', 'test'] };
  const narrowed = revisedDetail([], limits);
  const revised = revisedDetail(
    [
      event(1, 'candidate', '最初の版'),
      event(2, 'ready', '条件どおりです'),
      event(3, 'revise', '修正を依頼しました。単位も表示'),
      event(4, 'candidate', repaired.summary),
    ],
    { ...limits, remote_source: true },
  );
  const lines = `${row('取得範囲の外', '利用や影響は未確認です（範囲は上）')}\n${row('承認', `accept ${id}`)}`;
  includes(await show(narrowed), [row('送信対象', 'src、test'), lines]);
  includes(await show(revised), [row('GitHub 取得対象', 'src、test'), lines]);

  const { input } = task();
  const others: Detail[] = [
    // A limit for the changes alone hides nothing from the agents.
    revisedDetail([], { input: { ...input, allowed_paths: ['src'] } }),
    detail({ task: task({ ...limits, state: 'proposal', stage: 'plan' }), actions: ['approve', 'revise'] }),
    detail({ task: task(limits), artifact: artifact({ answer: '回答' }) }),
    { ...narrowed, task: { ...narrowed.task, state: 'approved' }, actions: ['revise'] },
  ];
  for (const other of others) assert.ok(!(await show(other)).includes('取得範囲の外'));
});

test('the last request is shown in full with its first reply and the latest report', async () => {
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' as const };
  const limits = `${'受付の不具合です。'.repeat(20)}午前9時から午後5時の間だけです。`;
  // The second line imitates a line of the overview.
  const note = `${limits}\n${row('最新の報告', 'r9')}\u001b[2J\n祝日は受け付けません。`;
  const history = [
    event(1, 'candidate', '最初の版'),
    { ...event(2, 'revise', '修正を依頼しました。単位も表示'), by },
    event(3, 'candidate', '単位を加えました'),
    event(4, 'ready', '条件どおりです'),
    { ...event(5, 'revise', `修正を依頼しました。${note}`), by },
    event(6, 'candidate', '9:00〜17:00 に制限しました'),
    event(8, 'rework', '自動修正 1/2'),
    event(9, 'candidate', repaired.summary),
  ];
  const text = await show(revisedDetail(history, { guidance: note }));
  includes(text, [
    `${row('最新の指摘', 'r5', '山田（01234567）')}\n      修正を依頼しました。${limits}\n`,
    '\n      最新の報告　r9\ufffd[2J\n      祝日は受け付けません。\n最初の返答　r6　途中版での返答\n',
    '\n      9:00〜17:00 に制限しました\n最新の報告　r9\n      検証を直しました\n',
    '採否や確定した条件を示すものではありません。\n最初の返答の後にも報告があります。',
    row('以前の指摘とその後の記録', `history ${id}`),
    '承認の前に確認　最新の指摘と返答（内容は上）\n',
  ]);
  // Neither an earlier exchange nor the same text twice.
  assert.doesNotMatch(text, /単位|補足|実装担当の報告|起点/);
});

test('a short request that continues a revision does not hide the one that began it', async () => {
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' as const };
  const other = { id: 'fedcba9876543210', name: '佐藤', source: 'oidc' as const };
  const limits = `${'受付の不具合です。'.repeat(20)}午前9時から午後5時の間。`;
  const begun = [
    event(1, 'candidate', '最初の版'),
    event(2, 'ready', '条件どおりです'),
    { ...event(3, 'revise', `${limits}\n土曜は除く`), by },
    event(4, 'candidate', '9:00〜17:00 に制限しました'),
    event(5, 'rework_limit', '自動修正の上限に達しました'),
  ];
  const last = [
    { ...event(8, 'revise', '検証の結果に従って修正してください'), by: other },
    event(9, 'candidate', repaired.summary),
  ];
  const origin = `${row('起点の指摘', 'r3', '山田（01234567）')}\n      ${limits}\n      土曜は除く\n`;
  const asked = `${row('最新の指摘', 'r8', '佐藤（fedcba98）')}\n      検証の結果に従って修正してください\n`;
  const text = await show(revisedDetail([...begun, ...last]));
  includes(text, [
    `${origin}${asked}${row('今回の返答', 'r9')}\n      検証を直しました\n`,
    '採否や確定した条件を示すものではありません。\n起点の指摘の修正が止まり、最新の指摘で続けました。',
    row('承認の前に確認', '起点と最新の指摘、返答（内容は上）'),
  ]);
  // The reply to the origin belongs to an earlier version, so it stays in the history.
  assert.doesNotMatch(text, /9:00|間の指摘|最初の返答/);

  const between = [event(6, 'revise', '単位も表示'), event(7, 'rework_limit', '上限')];
  const longer = await show(revisedDetail([...begun, ...between, ...last]));
  includes(longer, [`${origin}${row('間の指摘', '1 件', '下の history で読めます')}\n${asked}`]);
  assert.ok(!longer.includes('単位も表示'));
});

test('an amendment of a finished version is not shown as a reply to the earlier request', async () => {
  const history = [
    event(1, 'candidate', '最初の版'),
    event(2, 'ready', '条件どおりです'),
    event(3, 'revise', '修正を依頼しました。単位も表示'),
    event(4, 'candidate', '単位を加えました'),
    event(5, 'ready', '条件どおりです'),
    event(6, 'accept', '検証済みの差分を承認しました'),
    event(7, 'amend', '条件 1 を変更しました'),
    event(8, 'candidate', repaired.summary),
    event(9, 'ready', '条件どおりです'),
  ];
  const amendments = [{ revision: 7, number: 1, before: '秒まで表示する', after: 'ミリ秒まで表示する' }];
  const revised = { summary: '修正依頼（r3）時の版から変わったファイル 1 件' };
  const text = await show({
    ...revisedDetail(history, { amendments }),
    criteria: ['ミリ秒まで表示する'],
    revised,
  });
  includes(text, [
    '現在の条件（r7 で変更）\n1. ミリ秒まで表示する\n',
    row('実装担当の報告（この版の作成時）', repaired.summary),
    row('以前の指摘とその後の記録', `history ${id}`),
  ]);
  assert.doesNotMatch(text, /最新の指摘|今回の返答|単位/);
});

test('a reply without an edit, a missing check and a missing reply are told apart', async () => {
  const history = [event(2, 'candidate', '最初の版'), event(3, 'revise', '24時間にすべきです')];
  const after = (...later: Detail['history']): Promise<string> => show(revisedDetail([...history, ...later]));

  const announced = '記録済みの検証結果を使い、AI の判断をやり直します。';
  const reply = `差分は同じです。${announced}実装担当の説明「日中だけの依頼です」`;
  const unchanged = await after(event(4, 'revise_unchanged', reply));
  includes(unchanged, [
    '今回の返答　r4\n      差分は同じです。実装担当の説明「日中だけの依頼です」\n指摘と返答は、その時の発言です。',
    row('実装担当の報告（この版の作成時）', repaired.summary),
  ]);
  assert.doesNotMatch(unchanged, /やり直します|最初の返答/);

  // Only the first one is a reply. The other is a decision after the recheck.
  const lacking = await after(event(4, 'needs_check', '境界の検証がない'), event(7, 'needs_check', '保留'));
  includes(lacking, ['今回の返答　r4\n      境界の検証がない\n']);
  assert.ok(!lacking.includes('保留'));

  includes(await after(), ['採用した返答はまだありません。下の報告と検証は依頼時の版のものです。\n']);
  const plain = await show(revisedDetail(history.slice(0, 1)));
  assert.doesNotMatch(plain, /最新の指摘|以前の指摘/);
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
