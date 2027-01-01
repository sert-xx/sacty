import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RequestOptions } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import { editOf, initialEditor, isDirty, reduceEditor } from '../src/features/contexts/editor-state';
import {
  type ContextCatalog,
  type ContextChange,
  type ContextMaterial,
  decisionProject,
  diffLines,
  draftProblem,
  type EditorData,
  guidanceNotice,
  initialContext,
  type ProjectEntry,
  savedUrl,
  stageViews,
  writeMode,
} from '../src/features/contexts/model';
import {
  type ContextApi,
  describeFailure,
  openLayers,
  previewEdit,
  readContext,
  saveEdit,
  tokenProblem,
} from '../src/features/contexts/requests';

const admin = 'synthetic-operator-token-for-test';
const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

function editorData(commit: string, files: Record<string, string>): EditorData {
  const ref = 'refs/heads/main';
  return {
    layers: [{ name: 'team', ref, write: 'direct' }],
    documents: [{ version: { name: 'team', ref, commit, digest: 'd' }, files }],
  };
}

const change: ContextChange = {
  preview: 'p1',
  base: first,
  path: 'README.md',
  diff: '',
  policy: 'direct',
  digest: 'd',
};

interface Call {
  path: string;
  body?: unknown;
  options?: RequestOptions;
}

function fakeApi(reply: unknown): { api: ContextApi; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    api: {
      get: async <T>(path: string, options?: RequestOptions): Promise<T> => {
        calls.push({ path, options });
        return reply as T;
      },
      post: async <T>(path: string, body: unknown, options?: RequestOptions): Promise<T> => {
        calls.push({ path, body, options });
        return reply as T;
      },
    },
  };
}

const opened = (files: Record<string, string>) =>
  reduceEditor(initialEditor('team'), { type: 'opened', data: editorData(first, files) });

test('Git の層がない規約でも、ルールとスキルを表示できる', () => {
  const view: ContextMaterial = {
    digest: 'd',
    versions: [],
    stages: {
      implement: {
        rules: [{ source: '1/base/rules.md', text: '用語をそろえる' }],
        skills: { boundary: { source: '1/base/skills/boundary/SKILL.md', text: '境界', locked: true } },
      },
      decide: { rules: [], skills: {} },
    },
  };
  const [implement, ...rest] = stageViews(view, false);
  assert.equal(implement?.rules[0]?.text, '用語をそろえる');
  assert.equal(implement?.skills[0]?.[1].locked, true);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    stageViews(view, true).map((stage) => stage.stage),
    ['implement', 'decide'],
  );
});

test('プロジェクトで選べる規約だけを初期値にする', () => {
  const project = (contexts: string[]): ProjectEntry => ({ contexts, source: '', branch: 'main', github: '' });
  const catalog: ContextCatalog = {
    context: 'base',
    orchestrator: '',
    git_profiles: [],
    projects: { app: project(['base', 'team']), docs: project(['study']), none: project([]) },
  };
  assert.equal(initialContext(catalog, 'app'), 'base');
  assert.equal(initialContext(catalog, 'app', 'team'), 'team');
  assert.equal(initialContext(catalog, 'docs', 'team'), 'study');
  assert.equal(initialContext(catalog, 'none'), '');

  // 登録したプロジェクトの規約は 1 つで、登録名で読む。不備があれば読みに行かない。
  const fault = { code: 'invalid', message: '登録に不備があります' } as const;
  const registered = { ...catalog, registered: { shop: {}, broken: { fault } } };
  assert.equal(initialContext(registered, 'shop', 'base'), 'shop');
  assert.equal(initialContext(registered, 'broken'), '');
  assert.equal(initialContext(registered, 'app'), 'base');
});

test('決定、書き込み方法、リンク先を推測で広げない', () => {
  assert.equal(decisionProject('team/decisions/app/stock.md'), 'app');
  assert.equal(decisionProject('team/knowledge/decisions.md'), '');
  assert.equal(writeMode({ write: 'direct' }), 'direct');
  assert.equal(writeMode({ write: 'force' }), 'readonly');
  assert.equal(writeMode({}), 'readonly');
  const pull = 'https://github.com/example/rules/pull/12';
  const commit = `https://github.com/example/rules/commit/${first}`;
  assert.equal(savedUrl(pull), pull);
  assert.equal(savedUrl(commit), commit);
  for (const url of [undefined, 'javascript:alert(1)', 'https://example.invalid/pull/1', `${pull}?x=1`])
    assert.equal(savedUrl(url), '');
});

test('差分の見出しを追加や削除の行と混同しない', () => {
  const diff = 'diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n--- 旧\n+新\n';
  assert.deepEqual(
    diffLines(diff).map((line) => line.kind),
    ['plain', 'plain', 'plain', 'hunk', 'remove', 'add'],
  );
});

test('管理トークンは要求のオプションだけで渡す', async () => {
  const { api, calls } = fakeApi({ layers: null, documents: null });
  const edit = { profile: 'team', layer: 'team', commit: first, file: 'README.md', text: '新' };
  assert.deepEqual(await openLayers(api, 'team/a', admin), { layers: [], documents: [] });
  await previewEdit(api, edit, admin);
  await saveEdit(api, edit, 'p1', admin);
  await readContext(api, 'app & docs', 'base');
  assert.deepEqual(
    calls.map((call) => call.path),
    [
      '/api/admin/contexts/team%2Fa',
      '/api/admin/context-edit',
      '/api/admin/context-edit',
      '/api/contexts/base?project=app%20%26%20docs',
    ],
  );
  assert.deepEqual(calls[1]?.body, edit);
  assert.deepEqual(calls[2]?.body, { ...edit, preview: 'p1' });
  assert.deepEqual(
    calls.map((call) => call.options?.admin),
    [admin, admin, admin, undefined],
  );
  assert.ok(!JSON.stringify(calls.map(({ path, body }) => [path, body])).includes(admin));
});

test('管理トークンの明らかな誤りを、値を示さずに伝える', () => {
  assert.equal(tokenProblem(admin), '');
  for (const token of ['short-token', `${admin}あ`, `${admin} `]) {
    assert.ok(tokenProblem(token));
    assert.ok(!tokenProblem(token).includes(token));
  }
});

test('認証、競合、結果不明の失敗を区別する', () => {
  const failure = (status: number, message = '失敗') => Object.assign(new Error(message), { status });
  assert.equal(describeFailure(failure(403), 'check').denied, true);
  assert.equal(describeFailure(failure(403), 'read').denied, false);
  assert.equal(describeFailure(failure(409, '更新されました'), 'check').message, '更新されました。');
  assert.equal(describeFailure(failure(409), 'save').stale, true);
  assert.equal(describeFailure(failure(400), 'save').stale, false);
  assert.equal(describeFailure(failure(504), 'save').stale, true);
  assert.equal(describeFailure(failure(0), 'save').stale, true);
  assert.equal(describeFailure(failure(0), 'check').stale, false);
  const unknown = describeFailure(new TypeError(`invalid header ${admin}`), 'save');
  assert.equal(unknown.stale, true);
  assert.ok(!unknown.message.includes(admin));
});

test('確認した内容だけを保存の対象にし、編集に戻ると無効にする', () => {
  let state = reduceEditor(opened({ 'README.md': '旧' }), { type: 'text', text: '新' });
  const edit = editOf(state);
  assert.ok(edit);
  assert.equal(edit.commit, first);
  state = reduceEditor(state, { type: 'previewed', edit, change });
  assert.equal(state.step, 'confirm');
  assert.equal(state.pending, edit);
  state = reduceEditor(state, { type: 'back' });
  assert.deepEqual([state.step, state.pending, state.change, state.text], ['edit', null, null, '新']);
  state = reduceEditor(state, { type: 'revert' });
  assert.equal(state.text, '旧');
  assert.equal(isDirty(state), false);
});

test('競合後に読み直しても、編集中の本文を残して最新と見比べられる', () => {
  let state = reduceEditor(opened({ 'README.md': '旧' }), { type: 'text', text: '自分の変更' });
  state = reduceEditor(state, { type: 'back', stale: true });
  assert.equal(state.stale, true);
  state = reduceEditor(state, {
    type: 'reread',
    data: editorData(second, { 'README.md': 'ほかの変更' }),
  });
  assert.deepEqual(
    [state.stale, state.text, state.latest, editOf(state)?.commit],
    [false, '自分の変更', 'ほかの変更', second],
  );
});

test('読み直しで、保存済み、削除済み、層の消失を扱う', () => {
  const draft = reduceEditor(opened({ 'README.md': '旧' }), { type: 'text', text: '新' });
  const saved = reduceEditor(draft, {
    type: 'reread',
    data: editorData(second, { 'README.md': '新' }),
  });
  assert.equal(isDirty(saved), false);
  assert.equal(saved.latest, null);
  const removed = reduceEditor(draft, { type: 'reread', data: editorData(second, {}) });
  assert.deepEqual([removed.creating, removed.file, removed.text], [true, 'README.md', '新']);
  const missing = reduceEditor(draft, { type: 'reread', data: { layers: [], documents: [] } });
  assert.deepEqual([missing.stale, missing.text], [true, '新']);
});

test('空の層では新しいファイルから始め、既存のファイルを黙って上書きしない', () => {
  const blank = opened({});
  assert.equal(blank.creating, true);
  assert.equal(isDirty(blank), false);
  const document = editorData(first, { 'README.md': '旧' }).documents[0];
  assert.ok(draftProblem(document, 'README.md', '新', true));
  assert.ok(draftProblem(document, '', '新', true));
  assert.ok(draftProblem(document, 'README.md', ' ', false));
  assert.ok(draftProblem(document, 'README.md', '旧', false));
  assert.equal(draftProblem(document, 'README.md', '新', false), '');
  assert.equal(draftProblem(document, 'rules/stock.md', '新', true), '');
});

test('command guidance is visible in either language while other diagnostic text is preserved', () => {
  const advice = 'Sacty は Codex のコマンド禁止を適用しません。必要な制限は実行環境で設定してください';
  const why =
    '提案は作れますが、規約の禁止を守れないため、使う CLI（Claude Code）では実装を始められません。team/agents/claude/settings.json';
  setLanguage('ja');
  try {
    assert.equal(guidanceNotice(advice), advice);
    assert.equal(guidanceNotice(why), why);
    setLanguage('en');
    assert.match(guidanceNotice(advice), /does not enforce Codex command rules.*execution environment/);
    assert.equal(guidanceNotice(why), why);
    assert.equal(guidanceNotice('team: 補足'), 'team: 補足');
  } finally {
    setLanguage('ja');
  }
});
