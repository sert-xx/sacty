import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { all, attribute } from './dom';
import type { RequestOptions } from '@/lib/api';
import { read } from '@/lib/locale';
import type { ProjectChange, ProjectSettings, SettingsProposal } from '@/lib/types';
import { closeWarning, isSaving } from '../src/features/contexts/guard';
import { earlierPull } from '../src/features/contexts/model';
import { ProjectSettingsEditor } from '../src/features/settings';
import {
  chosenProject,
  downloads,
  keepLineEnds,
  proposalLabel,
  pullLink,
  type SettingsCatalog,
} from '../src/features/settings/model';
import { Confirmation, Current, ProposalFacts } from '../src/features/settings/parts';
import {
  checkChange,
  describeSettingsFailure,
  proposeChange,
  readSettings,
  type SettingsApi,
} from '../src/features/settings/requests';
import {
  draftProblem,
  editOf,
  initialSettings,
  isDirty,
  reduceSettings,
  type SettingsAction,
  type SettingsState,
} from '../src/features/settings/state';

const admin = 'synthetic-operator-token-for-test';
const url = 'https://github.com/example/project-context.git';
const pull = 'https://github.com/example/project-context/pull/7';
const preview = 'c'.repeat(64);
const earlier = 'e'.repeat(40);

function settingsWith(change: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    url,
    branch: 'main',
    commit: 'a'.repeat(40),
    digest: '1'.repeat(64),
    files: { project: 'version: 1\n', repositories: 'repositories: {}\n' },
    history: [{ commit: earlier, at: 0, title: '最初の設定' }],
    proposals: [],
    ...change,
  };
}

function changeWith(change: Partial<ProjectChange> = {}): ProjectChange {
  return {
    url,
    branch: 'main',
    commit: 'a'.repeat(40),
    digest: '2'.repeat(64),
    title: '設定の変更',
    body: '理由: 検証を加える',
    diff: '@@ -1 +1 @@\n-version: 1\n+version: 2\n',
    impacts: [],
    preview,
    ...change,
  };
}

function proposalWith(change: Partial<SettingsProposal> = {}): SettingsProposal {
  return { url: pull, state: 'open', digest: '2'.repeat(64), reference: preview.slice(0, 24), ...change };
}

const showProposal = (proposal: SettingsProposal) =>
  renderToStaticMarkup(createElement(ProposalFacts, { proposal, destination: url }));

/** 依頼した人を示す段落の中身。肩書きの重複や読み上げ用の語も見つけられるように、全体を比べる。 */
const requesterLines = (html: string) =>
  [...html.matchAll(/<p\b[^>]*>(.*?)<\/p>/gs)].map(([, line]) => line).filter((line) => /した人/.test(line));

const play = (state: SettingsState, ...actions: SettingsAction[]) => actions.reduce(reduceSettings, state);
const opened = (settings = settingsWith()) =>
  play(initialSettings, { type: 'opened', project: 'stock', settings });
const edited = (settings?: ProjectSettings) =>
  play(
    opened(settings),
    { type: 'text', file: 'project', text: 'version: 2\n' },
    { type: 'reason', reason: ' 検証を加える ' },
  );

function confirmed(): SettingsState {
  const state = edited();
  const edit = editOf(state);
  assert.ok(edit);
  return play(state, { type: 'checked', edit, change: changeWith() });
}

test('変えたファイルだけを送り、操作した人と送り先は送らない', () => {
  assert.deepEqual(editOf(edited()), {
    base: '1'.repeat(64),
    files: { project: 'version: 2\n' },
    reason: '検証を加える',
  });
  const restoring = play(edited(), { type: 'mode', mode: 'restore' }, { type: 'restore', commit: earlier });
  assert.deepEqual(editOf(restoring), { base: '1'.repeat(64), restore: earlier, reason: '検証を加える' });
  // 方法を切り替えても、書いた原文は残る。
  assert.equal(play(restoring, { type: 'mode', mode: 'files' }).texts.project, 'version: 2\n');
});

test('送る前に分かる誤りを伝える', () => {
  assert.match(draftProblem(opened()), /変更がありません/);
  assert.match(draftProblem(play(edited(), { type: 'reason', reason: ' ' })), /理由/);
  assert.match(
    draftProblem(play(edited(), { type: 'text', file: 'repositories', text: '' })),
    /空にできません/,
  );
  assert.match(draftProblem(play(edited(), { type: 'mode', mode: 'restore' })), /戻す版/);
  assert.equal(draftProblem(edited()), '');
});

test('隠された原文とないファイルは、書くまで変更として扱わない', () => {
  const settings = settingsWith({ files: {}, withheld: { project: '原文を表示しません' } });
  assert.equal(isDirty(opened(settings)), false);
  const state = edited(settings);
  assert.deepEqual(editOf(state)?.files, { project: 'version: 2\n' });
});

test('CRLF のファイルで、触れていない行を変更にしない', () => {
  assert.equal(keepLineEnds('a\r\nb\r\n', 'a\nc\n'), 'a\r\nc\r\n');
  assert.equal(keepLineEnds('a\nb\r\n', 'a\nc\n'), 'a\nc\n');
  const state = opened(settingsWith({ files: { project: 'a\r\nb\r\n' } }));
  assert.equal(isDirty(play(state, { type: 'text', file: 'project', text: 'a\nb\n' })), false);
});

test('開いた設定と違う Git や枝への提案は、確認に進めない', () => {
  const state = edited();
  const edit = editOf(state);
  assert.ok(edit);
  for (const other of [{ url: 'https://github.com/example/other.git' }, { branch: 'release' }]) {
    const next = play(state, { type: 'checked', edit, change: changeWith(other) });
    assert.deepEqual([next.step, next.stale, next.pending], ['edit', true, null]);
    assert.equal(next.texts.project, 'version: 2\n');
  }
});

test('競合しても入力を残し、両方が変えたファイルだけを見比べる', () => {
  const state = play(confirmed(), { type: 'conflict' });
  assert.deepEqual([state.step, state.stale, state.pending], ['edit', true, null]);
  const settings = settingsWith({
    digest: '3'.repeat(64),
    files: { project: 'version: 3\n', repositories: 'repositories: {web: {}}\n' },
  });
  const latest = play(state, { type: 'reread', settings });
  assert.deepEqual([latest.stale, latest.conflicts], [false, ['project']]);
  assert.deepEqual(latest.texts, { project: 'version: 2\n', repositories: 'repositories: {web: {}}\n' });
  assert.equal(editOf(latest)?.base, '3'.repeat(64));
  assert.deepEqual(Object.keys(editOf(latest)?.files ?? {}), ['project']);
});

test('読み直しで設定が変わっていたら伝え、読み取りの失敗では状態を崩さない', () => {
  const settings = settingsWith({ digest: '3'.repeat(64), files: { project: 'version: 3\n' } });
  const restoring = play(
    opened(),
    { type: 'mode', mode: 'restore' },
    { type: 'restore', commit: earlier },
    { type: 'reread', settings },
  );
  assert.equal(restoring.restore, earlier);
  assert.match(read(restoring.notice), /その変更も元に戻ります/);
  assert.equal(play(restoring, { type: 'reread', settings: settingsWith({ history: [] }) }).restore, '');

  assert.equal(play(initialSettings, { type: 'conflict' }), initialSettings);
  const unknown = play(confirmed(), { type: 'uncertain' }, { type: 'back' }, { type: 'conflict' });
  assert.ok(unknown.sent);
  assert.equal(play(confirmed(), { type: 'uncertain' }, { type: 'conflict' }).sent, null);
});

test('登録先の Git が替わったら、前の Git の入力を提案させない', () => {
  const settings = settingsWith({ url: 'https://github.com/example/other.git' });
  let state = play(edited(), { type: 'reread', settings });
  assert.deepEqual([state.moved, state.texts.project], [true, 'version: 2\n']);
  state = play(state, { type: 'reread', settings });
  assert.equal(state.moved, true);
  state = play(state, { type: 'revert' });
  assert.deepEqual([state.moved, state.texts.project, isDirty(state)], [false, 'version: 1\n', false]);
  assert.equal(play(opened(), { type: 'reread', settings }).moved, false);
});

test('結果が不明なら同じ内容で照合でき、読み直しても作成済みの PR を見つける', () => {
  const state = play(confirmed(), { type: 'uncertain' });
  assert.equal(state.step, 'confirm');
  assert.deepEqual(state.pending, editOf(edited()));
  const back = play(state, { type: 'back' });
  assert.deepEqual([back.step, back.stale, back.sent !== null], ['edit', true, true]);

  const others = [proposalWith({ reference: '' }), proposalWith({ reference: 'd'.repeat(24) })];
  const missing = play(back, { type: 'reread', settings: settingsWith({ proposals: others }) });
  assert.deepEqual([missing.step, missing.sent, missing.stale], ['edit', null, false]);
  assert.match(read(missing.notice), /一覧にありません/);
  assert.equal(missing.texts.project, 'version: 2\n');

  const made = proposalWith({ state: 'applied' });
  const found = play(back, { type: 'reread', settings: settingsWith({ proposals: [...others, made] }) });
  assert.deepEqual([found.step, found.proposal, isDirty(found)], ['done', made, false]);
});

test('PR の一覧を読めない間は、送った提案を未確認のまま残し、別の提案へ進めない', () => {
  const back = play(confirmed(), { type: 'uncertain' }, { type: 'back' });
  const unwritable = 'GitHub に接続できません';
  // 読めない間に設定が変わっても、忘れない。
  const settings = settingsWith({ digest: '3'.repeat(64), unwritable });
  const unknown = play(back, { type: 'reread', settings }, { type: 'reread', settings });
  assert.deepEqual([unknown.sent, unknown.stale, unknown.step], [back.sent, true, 'edit']);
  assert.match(read(unknown.notice), /まだ確認できていません/);
  assert.doesNotMatch(read(unknown.notice), /一覧にありません/);
  assert.equal(unknown.texts.project, 'version: 2\n');

  const made = proposalWith();
  const found = play(unknown, { type: 'reread', settings: settingsWith({ proposals: [made] }) });
  assert.deepEqual([found.step, found.proposal, found.sent], ['done', made, null]);
  const none = play(unknown, { type: 'reread', settings: settingsWith() });
  assert.deepEqual([none.sent, none.stale], [null, false]);

  const other = settingsWith({ url: 'https://github.com/example/other.git' });
  const moved = play(back, { type: 'reread', settings: other });
  assert.match(read(moved.notice), /結果は、まだ確認できていません。前の Git（.*project-context\.git）/);
});

test('送った後に内容が変わった PR も見つけ、確認した内容とは伝えない', () => {
  const back = play(confirmed(), { type: 'uncertain' }, { type: 'back' });
  const digest = '9'.repeat(64);
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const altered = proposalWith({ digest, altered: { requested_by: [by] } });
  for (const [proposal, expected] of [
    [altered, altered],
    [proposalWith({ digest }), proposalWith({ digest, altered: {} })],
  ]) {
    const found = play(back, { type: 'reread', settings: settingsWith({ proposals: [proposal] }) });
    assert.deepEqual([found.step, found.proposal], ['done', expected]);
  }
  const other = { ...by, id: 'fedcba9876543210', name: '佐藤' };
  for (const [people, expected] of [
    [[by], '最初に依頼した人 · 山田（01234567）（今の内容は確認していません）'],
    [
      [by, other],
      '最初に依頼した人 · 山田（01234567）、佐藤（fedcba98）（いずれも今の内容は確認していません）',
    ],
    [undefined, '依頼した人は、このサービスの記録にありません'],
  ] as const) {
    const html = showProposal(proposalWith({ altered: { requested_by: people && [...people] } }));
    assert.deepEqual(
      all(html, 'a').map((link) => attribute(link, 'href')),
      [pull],
    );
    assert.match(html, /内容が確認時と違う/);
    assert.deepEqual(requesterLines(html), [expected]);
  }
});

interface Call {
  path: string;
  body?: unknown;
  options?: RequestOptions;
}

function fakeApi(reply: unknown): { api: SettingsApi; calls: Call[] } {
  const calls: Call[] = [];
  const answer = async (call: Call) => {
    calls.push(call);
    return reply;
  };
  return {
    calls,
    api: {
      get: async <T>(path: string, options?: RequestOptions) => (await answer({ path, options })) as T,
      post: async <T>(path: string, body: unknown, options?: RequestOptions) =>
        (await answer({ path, body, options })) as T,
    },
  };
}

test('管理トークンは要求のオプションだけで渡し、送信は中断させない', async () => {
  const edit = editOf(edited());
  assert.ok(edit);
  const { signal } = new AbortController();
  const checking = fakeApi({ change: changeWith() });
  await readSettings(checking.api, 'stock', admin, signal);
  await checkChange(checking.api, 'stock', edit, admin, signal);
  const sending = fakeApi({ proposal: proposalWith() });
  await proposeChange(sending.api, 'stock', edit, preview, admin);
  const calls = [...checking.calls, ...sending.calls];
  assert.deepEqual(
    calls.map(({ path, body }) => [path, body]),
    [
      ['/api/admin/projects/stock/settings', undefined],
      ['/api/admin/projects/stock/settings', edit],
      ['/api/admin/projects/stock/settings', { ...edit, preview }],
    ],
  );
  assert.deepEqual(
    calls.map(({ options }) => [options?.admin, options?.signal]),
    [
      [admin, signal],
      [admin, signal],
      [admin, undefined],
    ],
  );
  // 差分の応答を、提案できたものとして扱わない。
  await assert.rejects(proposeChange(checking.api, 'stock', edit, preview, admin));
});

test('失敗を、次の操作ごとに分ける', () => {
  const failure = (status: number, message = '失敗') => Object.assign(new Error(message), { status });
  const kind = (status: number, phase: 'check' | 'send') =>
    describeSettingsFailure(failure(status), phase).kind;
  assert.deepEqual(
    [403, 409, 412, 400, 503, 0].map((status) => kind(status, 'send')),
    ['denied', 'stale', 'unsent', 'refused', 'unknown', 'unknown'],
  );
  assert.equal(kind(503, 'check'), 'refused');
  assert.match(describeSettingsFailure(failure(503, '枝に別の変更があります'), 'send').message, /^枝に別の/);
  const hidden = describeSettingsFailure(new TypeError(`invalid header ${admin}`), 'send');
  assert.equal(hidden.kind, 'unknown');
  assert.ok(!hidden.message.includes(admin));
});

test('設定の Git の PR だけをリンクにする', () => {
  assert.deepEqual(pullLink(pull, url), { url: pull, label: 'PR #7' });
  for (const other of [
    'https://github.com/example/warehouse/pull/7',
    `${pull}?x=1`,
    'https://example.invalid/example/project-context/pull/7',
    'javascript:alert(1)',
  ])
    assert.equal(pullLink(other, url), null);
  assert.equal(pullLink(pull, 'https://git.example.org/example/project-context.git'), null);
});

test('差分を隠した変更では、見せてよい全文だけを受け取れる', () => {
  assert.deepEqual(downloads('stock', changeWith()), [
    { name: 'stock-settings.patch', text: changeWith().diff },
  ]);
  const concealed = { message: '差分の代わりに全文を表示します', files: { project: 'version: 2\n' } };
  assert.deepEqual(downloads('stock', changeWith({ diff: undefined, concealed })), [
    { name: 'sacty.project.yaml', text: 'version: 2\n' },
  ]);
  assert.deepEqual(downloads('stock', changeWith({ diff: undefined })), []);
});

test('提案の状態を反映済みと取り違えない', () => {
  assert.match(proposalLabel('open').meaning, /マージされるまで/);
  assert.match(proposalLabel('closed').meaning, /変わっていません/);
  assert.equal(proposalLabel('constructor').label, '状態を確認できません');
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const html = showProposal(proposalWith({ requested_by: [by] }));
  assert.match(html, /提案中/);
  assert.deepEqual(requesterLines(html), ['依頼した人 · 山田（01234567）']);
  assert.deepEqual(requesterLines(showProposal(proposalWith())), [
    '依頼した人は、このサービスの記録にありません',
  ]);
});

test('確認では送り先と影響を示し、送れない理由があれば書き込むと書かない', () => {
  const show = (change: ProjectChange) =>
    renderToStaticMarkup(createElement(Confirmation, { change, restoring: false }));
  const impacts = [
    { kind: 'lost', target: 'web', message: '検証がないため使えません', needs: 'operator' } as const,
  ];
  const html = show(changeWith({ impacts }));
  for (const text of [url, 'main', '使えなくなる', '作業対象 web', '運用者の対応が必要', '理由: 検証を加える'])
    assert.ok(html.includes(text), text);
  assert.match(html, /ドラフト PR を作ります/);
  const refused = show(changeWith({ preview: undefined, unwritable: 'この Git への PR は許可されていません' }));
  assert.match(refused, /この Git への PR は許可されていません/);
  assert.doesNotMatch(refused, /ドラフト PR を作ります/);
});

test('PR の一覧を読めないときは、提案がないようには見せない', () => {
  const show = (change: Partial<ProjectSettings>) =>
    renderToStaticMarkup(createElement(Current, { settings: settingsWith(change) }));
  assert.match(show({ unwritable: 'GitHub に接続できません' }), /PR があるかどうかも、確認できていません/);
  assert.doesNotMatch(show({}), /確認できていません/);
});

test('壊れた定義でも、理由と直し方を示して編集を続けられる', () => {
  const settings = settingsWith({ definition_fault: { code: 'invalid', message: '2 行目を直してください' } });
  const html = renderToStaticMarkup(createElement(Current, { settings }));
  assert.match(html, /2 行目を直してください/);
  assert.match(html, /提案できます/);
  assert.equal(draftProblem(edited(settings)), '');
});

test('登録がないときと管理用の認証がないときは、誰が何をするかを示す', () => {
  const show = (catalog: SettingsCatalog, project = '') =>
    renderToStaticMarkup(
      createElement(ProjectSettingsEditor, {
        api: fakeApi({}).api,
        catalog,
        project,
        onProject: () => {},
        onGuard: () => {},
        onGit: () => {},
      }),
    );
  assert.match(show({ manage: true }), /運用者が行います/);
  assert.match(show({ manage: false, registered: { stock: { url } } }), /管理用の認証が用意されていません/);
  const html = show({ manage: true, registered: { stock: { url } } });
  assert.match(html, /管理トークン/);
  assert.ok(html.includes(url));
  // 運用設定に直接書いたものを選んでいたら、変更できるのは別の登録だけだと伝える。
  const direct = show({ manage: true, registered: { stock: { url } } }, 'local');
  assert.match(direct, /local は運用設定に直接書いたプロジェクトなので、ここでは変更できません/);
  assert.doesNotMatch(html, /直接書いたプロジェクトなので/);
});

test('選択が登録したプロジェクトでなければ、複数の中から推測しない', () => {
  const catalog = { manage: true, registered: { stock: { url }, shop: { url } } };
  assert.equal(chosenProject(catalog, 'shop'), 'shop');
  assert.equal(chosenProject(catalog, 'local'), '');
  assert.equal(chosenProject({ manage: true, registered: { stock: { url } } }, ''), 'stock');
});

test('規約と設定の未保存を、互いに上書きせずに伝える', () => {
  assert.equal(closeWarning({ rules: 'idle', settings: 'idle' }), '');
  assert.equal(closeWarning({ rules: 'dirty', settings: 'idle' }), '保存していない規約の変更があります。');
  assert.match(closeWarning({ rules: 'dirty', settings: 'dirty' }), /規約の変更と.*設定の変更/);
  assert.match(closeWarning({ rules: 'idle', settings: 'unsettled' }), /結果を確認できていません/);
  assert.equal(isSaving({ rules: 'dirty', settings: 'saving' }), true);
});

test('規約の再送で見つけた閉じた PR を、作成したと伝えない', () => {
  assert.equal(earlierPull({ policy: 'pull_request', pull: 'open' }), '');
  assert.match(earlierPull({ policy: 'pull_request', pull: 'closed' }), /閉じられています/);
  assert.match(earlierPull({ policy: 'pull_request', pull: 'merged' }), /マージされています/);
  assert.equal(earlierPull({ policy: 'direct' }), '');
});
