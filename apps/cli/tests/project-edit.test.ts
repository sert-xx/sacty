import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError, describeFailure } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type {
  ProjectChange,
  ProjectEdit,
  ProjectEditResult,
  ProjectSettings,
  SettingsProposal,
} from '@sacty/contracts/project-edit';
import type { Creator } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { creator } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

const url = 'https://github.com/example/stock-context.git';
const pull = 'https://github.com/example/stock-context/pull/7';
const base = 'a'.repeat(64);
const preview = 'c'.repeat(64);
const older = `0123456789ab${'d'.repeat(28)}`;
const project = 'version: 1\nname: 在庫\n';
const repositories = 'repositories:\n  web: {}\n';
const person: Creator = { id: '0123456789abcdef', name: '山田', source: 'oidc' };

const proposal: SettingsProposal = {
  url: pull,
  state: 'open',
  digest: 'e'.repeat(64),
  reference: 'c'.repeat(24),
  requested_by: [person],
};

const change: ProjectChange = {
  url,
  branch: 'main',
  commit: 'b'.repeat(40),
  digest: 'e'.repeat(64),
  title: 'プロジェクトの設定を変更',
  body: '表示名を直す',
  diff: '-name: 在庫\n+name: 在庫管理\n',
  impacts: [
    { kind: 'loosened', target: 'web', message: '検証が減ります' },
    { kind: 'lost', target: 'api', message: '許可がありません', needs: 'operator' },
  ],
  preview,
};

function settings(parts: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    url,
    commit: 'b'.repeat(40),
    digest: base,
    branch: 'main',
    files: { project, repositories },
    history: [
      { commit: 'b'.repeat(40), at: 0, title: '対象を追加' },
      { commit: older, at: 0, title: '登録' },
    ],
    proposals: [],
    ...parts,
  };
}

const showing = (parts?: Partial<ProjectSettings>): Partial<Service> => ({
  projectSettings: async () => settings(parts),
});

/** Records every edit that leaves the command. */
function editing(answer: () => ProjectEditResult) {
  const calls: { name: string; edit: ProjectEdit; by: Creator }[] = [];
  const editProject: Service['editProject'] = async (name, edit, by) => {
    calls.push({ name, edit, by });
    return answer();
  };
  return { calls, methods: { ...showing(), editProject } };
}

/** What a person does with the sheet in an editor. */
async function sheetOf(args: readonly string[] = [], parts?: Partial<ProjectSettings>): Promise<string> {
  const text = await output(['project-edit', 'stock', '-draft', ...args], showing(parts));
  return text.replace('reason: ""', 'reason: 表示名を直す').replace('name: 在庫\n', 'name: 在庫管理\n');
}

test('the settings are shown with their history and what to do next', async () => {
  const text = await output(['project-edit', 'stock'], showing({ proposals: [proposal] }));
  includes(text, [
    row('設定の Git の版', `${url}@bbbbbbbbbbbb`, 'main'),
    `\n# sacty.project.yaml\n${project}\n# repositories.yaml\n${repositories}`,
    row('変更の履歴', '2 件（新しい順）'),
    row('設定変更の PR', '1 件'),
    `${row('PR', pull)}\n${row('  状態', 'マージ待ち。マージされるまで、新しい依頼は今の設定を使います')}`,
    row('  依頼した人', '山田（01234567）'),
    'project-edit stock -draft > 控え.yaml',
    'project-edit stock -draft -restore コミット > 控え.yaml',
    'project-edit stock -check < 控え.yaml',
  ]);
  assert.match(text, /^ {2}0123456789ab\u3000\d{4}\/\d\d\/\d\d [\d:]{8}\u3000登録$/m);
  assert.ok(!text.includes('要対応') && !text.includes('作れません'));
  assert.deepEqual(JSON.parse(await output(['-json', 'project-edit', 'stock'], showing())), settings());
});

test('a broken definition, a hidden text and a missing permission are explained beside the next steps', async () => {
  const fault = { code: 'invalid', message: 'version には 1 を指定してください' } as const;
  const parts: Partial<ProjectSettings> = {
    files: {},
    withheld: { project: '認証情報と見られる値があるため、原文を表示しません' },
    definition_fault: fault,
    unwritable: '運用者が git_access.proposals に加えてください',
    history: [],
  };
  const text = await output(['project-edit', 'stock'], showing(parts));
  includes(text, [
    row('原文を隠しています', '認証情報と見られる値があるため、原文を表示しません'),
    row('repositories.yaml', 'Git にありません'),
    row('変更の履歴', 'なし'),
    row('設定変更の PR', '確認できません。理由は、下の「PR は作れません」にあります'),
    [
      row('要対応', fault.message),
      row('PR は作れません', '運用者が git_access.proposals に加えてください'),
      row('変更する', 'project-edit stock -draft > 控え.yaml'),
    ].join('\n'),
  ]);
  assert.ok(!text.includes('-restore'));
});

test('an edited sheet is checked and then confirmed without copying a version', async () => {
  const { calls, methods } = editing(() => ({ change }));
  const input = await sheetOf();
  const text = await output(['project-edit', 'stock', '-check'], methods, { input });
  const edit = {
    base,
    files: { project: 'version: 1\nname: 在庫管理\n', repositories },
    reason: '表示名を直す',
  };
  assert.deepEqual(calls, [{ name: 'stock', edit, by: creator }]);
  includes(text, [
    [
      row('送り先', url, 'main@bbbbbbbbbbbb'),
      '',
      '影響（マージ後の新しい依頼から。受付済みの依頼は変わりません）',
      row('  制限が緩む', 'web', '検証が減ります'),
      row('  使えなくなる', 'api', '許可がありません', '有効にする前に、運用者の対応が必要'),
      '',
      '差分',
      '-name: 在庫',
      '+name: 在庫管理',
      '',
      'PR に載る文（Git を閲覧できる人は全員読めます）',
      'プロジェクトの設定を変更',
      '表示名を直す',
    ].join('\n'),
    'まだ何も書いていません',
    `project-edit stock -preview ${preview} < 控え.yaml`,
  ]);

  const sent = editing(() => ({ proposal }));
  const done = await output(['project-edit', 'stock', '-preview', preview], sent.methods, { input });
  assert.deepEqual(sent.calls, [{ name: 'stock', edit: { ...edit, preview }, by: creator }]);
  includes(done, [row('PR', pull), 'マージ待ち', row('  参照番号', 'c'.repeat(24))]);
  assert.doesNotMatch(done, /保存しました|反映しました|作成しました/);

  const json = await output(['-json', 'project-edit', 'stock', '-check'], methods, { input });
  assert.deepEqual(JSON.parse(json), { change });
});

test('every state of a pull request says which definition new requests use', async () => {
  const input = await sheetOf();
  for (const [state, expected] of [
    ['outdated', /今の設定から作り直して/],
    ['closed', /理由を変えて確認し直して/],
    ['applied', /新しい依頼はこの設定を使います/],
    ['differs', /この PR の内容と違います/],
  ] as const) {
    const found: SettingsProposal = { ...proposal, state, requested_by: undefined };
    const { methods } = editing(() => ({ proposal: found }));
    const text = await output(['project-edit', 'stock', '-preview', preview], methods, { input });
    assert.match(text, expected);
    includes(text, [row('  依頼した人', '記録なし')]);
  }
});

test('only a list that was read can say that there is no recent pull request, and never that there is none', async () => {
  const none = row('設定変更の PR', '直近の PR にはありません。それより古い PR は、GitHub で確かめてください');
  includes(await output(['project-edit', 'stock'], showing()), [none]);
  const unwritable = 'GitHub に接続できません';
  assert.ok(!(await output(['project-edit', 'stock'], showing({ unwritable }))).includes(none));
});

test('an altered pull request keeps its address and names nobody as if they had confirmed it', async () => {
  const altered = { requested_by: [person] };
  const found: SettingsProposal = { ...proposal, requested_by: undefined, altered };
  const text = await output(['project-edit', 'stock'], showing({ proposals: [found] }));
  includes(text, [
    row('PR', pull),
    row('  内容', '確認した時と違います。GitHub で今の差分を確かめてください'),
    row('  最初に依頼した人', '山田（01234567）', '今の内容は確認していません'),
  ]);
  const unrecorded = showing({ proposals: [{ ...found, altered: {} }] });
  includes(await output(['project-edit', 'stock'], unrecorded), [
    '確認した時と違います',
    row('  依頼した人', '記録なし'),
  ]);
});

test('an earlier version is chosen by the commit of the history', async () => {
  const input = await sheetOf(['-restore', '0123456789ab']);
  const { calls, methods } = editing(() => ({ change }));
  await output(['project-edit', 'stock', '-check'], methods, { input });
  assert.deepEqual(calls[0].edit, { base, restore: older, reason: '表示名を直す' });
  for (const commit of ['01234', 'f'.repeat(40), 'HEAD', '../main']) {
    const started = start(['project-edit', 'stock', '-draft', '-restore', commit], showing());
    await refused(started.done, /履歴」に表示されたコミット/, commit);
    assert.equal(started.output, '');
  }
});

test('without a permission, the difference is shown and no confirmation is offered', async () => {
  const input = await sheetOf();
  const unwritable = '運用者が git_access.proposals に加えてください';
  const open = editing(() => ({ change: { ...change, preview: undefined, unwritable } }));
  const text = await output(['project-edit', 'stock', '-check'], open.methods, { input });
  includes(text, ['+name: 在庫管理', row('PR は作れません', unwritable), 'Git で反映してもらって']);
  assert.ok(!text.includes('-preview'));

  const concealed = { message: '今の設定に認証情報と見られる値があります', files: { project } };
  const hidden = editing(() => ({ change: { ...change, diff: undefined, concealed } }));
  includes(await output(['project-edit', 'stock', '-check'], hidden.methods, { input }), [
    `${row('差分を隠しています', concealed.message)}\n# sacty.project.yaml\n${project}`,
    `-preview ${preview}`,
  ]);
});

test('a failure keeps the sheet and leads to the only safe next step', async () => {
  const input = await sheetOf();
  const conflict = new ApplicationError('conflict', '設定が更新されました');
  const lost = new ApplicationError('external', '結果を確認できません');
  const scope = new ApplicationError('scope', '許可がありません');
  for (const [mode, error, expected] of [
    [['-check'], conflict, /更新されました\n今の控えは残し.*-draft.*base だけを書き換える/],
    [['-check'], lost, /^結果を確認できません$/],
    [['-preview', preview], conflict, /更新されました\n今回は PR を作っていません.*-check/],
    [['-preview', preview], lost, /確認できません\nPR ができているかは.*同じコマンドをもう一度/],
    [['-preview', preview], new DOMException('', 'TimeoutError'), /期限.*\nPR ができているかは/],
    [['-preview', preview], scope, /^許可がありません$/],
  ] as const) {
    const editProject = () => Promise.reject(error);
    const started = start(['project-edit', 'stock', ...mode], { editProject }, { input });
    await refused(started.done, expected);
    assert.deepEqual([started.output, started.closed], ['', 1]);
  }

  // Being stopped by the person stays what it is.
  const signal = AbortSignal.abort();
  const editProject = () => Promise.reject(signal.reason);
  const stopped = start(['project-edit', 'stock', '-preview', preview], { editProject }, { input, signal });
  await assert.rejects(stopped.done, (error) => describeFailure(error).kind === 'timeout');
});

test('a sheet that breaks a rule never leaves the command', async () => {
  const input = await sheetOf();
  for (const [text, expected] of [
    ['', /-draft で書き出せます/],
    [input.replace('reason: 表示名を直す', 'reason: ""'), /変更の理由/],
    [input.replace('name: 在庫管理', 'token: synthetic-value'), /認証情報と見られる値/],
    [`${input}by: { id: synthetic }\n`, /by は未定義の項目/],
    [`${input}url: https://github.com/example/other\n`, /url は未定義の項目/],
  ] as const) {
    // Any call of the service would fail with another message.
    const started = start(['project-edit', 'stock', '-check'], {}, { input: text });
    await refused(started.done, expected);
    await assert.rejects(started.done, (error) => !describeFailure(error).message.includes('synthetic'));
  }
  const wrong = start(['project-edit', 'stock', '-preview', 'abc'], {}, { input });
  await refused(wrong.done, /確認値は/);
});

test('unclear arguments do nothing', async () => {
  for (const [args, expected] of [
    [[], /プロジェクト名/],
    [['../stock'], /プロジェクト名/],
    [['-draft', 'stock'], /プロジェクト名/],
    [['stock', 'sacty.project.yaml'], /余分な引数/],
    [['stock', '-draft', '-check'], /どれか 1 つ/],
    [['stock', '-check', '-preview', preview], /どれか 1 つ/],
    // An unset variable of a script must not turn a confirmation into something else.
    [['stock', '-preview', ''], /-preview には/],
    [['stock', '-restore', older], /-draft と一緒に/],
    [['stock', '-check', '-restore', older], /-draft と一緒に/],
    [['stock', '-file', '/etc/hosts'], /-file は指定できません/],
  ] as const) {
    const started = start(['project-edit', ...args]);
    await refused(started.done, expected, args.join(' '));
    assert.equal(started.output, '');
  }
  assert.match(await output(['project-edit', 'stock', '-help']), /^project-edit NAME\n/);
});

test('a terminal gets the sheet without control characters', async () => {
  const files = { project: 'version: 1\nname: a\u202eb\n' };
  const args = ['project-edit', 'stock', '-draft'];
  assert.ok((await output(args, showing({ files }))).includes('a\u202eb'));
  const shown = await output(args, showing({ files }), { interactive: true });
  assert.ok(shown.includes('a\ufffdb') && !shown.includes('\u202e'));
});
