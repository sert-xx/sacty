import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import {
  backendLabel,
  blank,
  changeProject,
  check,
  describeRef,
  type Draft,
  needsNewKey,
  sample,
  scopeNote,
  selectable,
  settle,
  titleFrom,
  toInput,
} from '@/features/create/draft';
import { type Api, ApiError } from '@/lib/api';
import type { Catalog, CatalogBackend, CatalogProject, TaskRow } from '@/lib/types';

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base', 'shared'],
  backends: ['docker', 'trial'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});

const catalog: Catalog = {
  projects: {
    stock: project({ github: 'example/stock' }),
    memo: project({ source: 'notes', backends: ['trial'] }),
    warehouse: project({ environments: ['node'], backends: ['docker'], allowed_paths: ['src'], max_files: 8 }),
  },
  backends: { docker: { kind: 'docker', demo: false }, trial: { kind: 'docker', demo: true } },
  context: 'shared',
  backend: 'docker',
  concurrency: 2,
  max_reworks: 2,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
const direct: Catalog = { ...catalog, orchestrator: '' };
const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const input = (change: Partial<Draft>, settings = catalog) => {
  const value = draft(change);
  return toInput(settings, value, settle(settings, value));
};
const problemField = (change: Partial<Draft>) => {
  const value = draft(change);
  return check(value, settle(catalog, value))?.field;
};

test('タイトルが空なら、依頼文の最初の意味のある行から補う', () => {
  assert.equal(titleFrom('\n---\n## 通知が遅れる条件を調べて。\n詳細'), '通知が遅れる条件を調べて');
  assert.equal(titleFrom('- [ ] 残数の\t表示を直す'), '残数の 表示を直す');
  assert.equal(titleFrom('#42 を直す'), '#42 を直す');
  assert.equal(titleFrom(`一覧を速くする。${'あ'.repeat(80)}`), '一覧を速くする');
  assert.equal(titleFrom('😀'.repeat(80)), '新しい依頼');
  assert.equal(titleFrom('在'.repeat(80)), `${'在'.repeat(59)}…`);
  assert.equal(titleFrom(' \n '), '');
  assert.equal(input({ request: '調べて', title: ' 指定 ' }).title, '指定');
});

test('種類の候補は、総合判断・資料のみ・作業環境・参照元の有無に従う', () => {
  const modes = (name: string, settings = catalog, fixed?: string) =>
    settle(settings, draft({ project: name }), fixed).modes;
  assert.equal(settle(catalog, draft()).mode, 'ask');
  assert.ok(modes('stock').includes('quick') && !modes('stock').includes('prepare'));
  assert.ok(modes('memo').includes('epic') && !modes('memo').includes('plan'));
  assert.ok(modes('warehouse').includes('prepare'));
  assert.ok(!modes('warehouse', catalog, 'warehouse').includes('prepare'));
  assert.deepEqual(modes('stock', direct), ['auto', 'plan', 'quick']);
});

test('候補にない種類は送らず、未知の実行先は設定の値のまま示す', () => {
  assert.equal(settle(catalog, draft({ mode: 'removed' })).mode, 'ask');
  assert.equal(settle(direct, draft({ mode: 'research' })).mode, 'auto');
  const label = (kind: string) =>
    backendLabel(
      { ...catalog, backends: { edge: { kind: kind as CatalogBackend['kind'], demo: false } } },
      'edge',
    );
  assert.equal(label('kubernetes'), 'edge · Kubernetes');
  assert.equal(label('microvm'), 'edge · microvm');
  assert.equal(label('constructor'), 'edge · constructor');
});

test('既定の規約と実行先を使い、作業環境があれば規約を自動で選ぶ', () => {
  const plan = settle(catalog, draft());
  assert.deepEqual([plan.context, plan.backend], ['shared', 'docker']);
  assert.equal(settle(catalog, draft({ project: 'memo' })).backend, 'trial');
  assert.equal(settle(catalog, draft({ project: 'warehouse' })).context, '');
  assert.equal(settle(catalog, draft({ project: 'warehouse', context: 'base' })).context, 'base');
});

test('設定から消えたプロジェクトや確認中の参照元を、別のプロジェクトで代用しない', () => {
  assert.equal(settle(catalog, blank()).project, 'memo');
  assert.equal(problemField({ project: 'removed', request: '調べて' }), 'project');
  assert.equal(settle(catalog, draft(), '').project, '');
  assert.equal(settle(catalog, draft(), 'warehouse').project, 'warehouse');
});

test('プロジェクトを替えても文章を残し、固有の選択と参照を戻す', () => {
  const next = changeProject(draft({ request: '本文', context: 'base', refs: ['a@1'] }), 'memo');
  assert.deepEqual([next.request, next.context, next.refs], ['本文', '', []]);
});

test('手入力の依頼は、条件・範囲・参照した版をそのまま送る', () => {
  assert.deepEqual(
    input({ request: ' 表示を直す ', criteria: ' 一つ \n\n二つ', paths: 'src\n', refs: ['a@2'] }),
    {
      project: 'stock',
      mode: 'ask',
      context: 'shared',
      backend: 'docker',
      from: ['a@2'],
      allowed_paths: ['src'],
      title: '表示を直す',
      request: '表示を直す',
      criteria: ['一つ', '二つ'],
    },
  );
  assert.deepEqual(input({ request: '直す', lenses: ['scope'] }, direct).lenses, ['acceptance', 'scope']);
  assert.ok(!('allowed_paths' in input({ project: 'memo', request: '整理', paths: 'src' })));
});

test('Issue と作業環境の確認には、書きかけの本文を混ぜない', () => {
  const text = { request: '書きかけ', title: '題', criteria: '条件', refs: ['a@1'] };
  const issue = input({ ...text, source: 'issue', issue: ' 42 ' });
  assert.equal(issue.issue, 42);
  assert.ok(!('title' in issue) && !('request' in issue) && !('criteria' in issue));
  const prepare = input({ ...text, project: 'warehouse', mode: 'prepare', environment: 'node' });
  assert.deepEqual(prepare, {
    project: 'warehouse',
    mode: 'prepare',
    context: '',
    backend: 'docker',
    environment: 'node',
    title: '実装前の作業環境を確認',
  });
  assert.equal(settle(catalog, draft({ project: 'memo', source: 'issue' })).issue, false);
});

test('送る前に分かる不足を、直す欄と一緒に返す', () => {
  assert.equal(problemField({}), 'request');
  assert.equal(problemField({ title: '題だけ' }), undefined);
  assert.equal(problemField({ request: 'あ'.repeat(16001) }), 'request');
  assert.equal(problemField({ title: '😀'.repeat(180) }), undefined);
  assert.equal(problemField({ title: '題'.repeat(181) }), 'title');
  assert.equal(problemField({ request: '直す', mode: 'quick' }), 'criteria');
  assert.equal(problemField({ request: '直す', criteria: '同じ\n同じ' }), 'criteria');
  assert.equal(problemField({ request: '直す', criteria: '1\n2\n3\n4\n5\n6' }), 'criteria');
  assert.equal(problemField({ source: 'issue', issue: '0' }), 'issue');
  assert.equal(problemField({ source: 'issue', issue: '7', mode: 'quick' }), undefined);
  assert.equal(problemField({ project: 'warehouse', mode: 'prepare' }), undefined);
});

test('変更範囲の説明に、上限と対象を含める', () => {
  const note = scopeNote(catalog, settle(catalog, draft({ project: 'warehouse' })));
  assert.match(note, /8 ファイル/);
  assert.match(note, /変更範囲は src/);
});

test('参照の候補は、同じプロジェクトの停止していない版を新しい順に並べる', () => {
  const row = (id: string, name: string, outputs: TaskRow['outputs']): TaskRow => ({
    id,
    title: `${id} の調査`,
    project: name,
    issue: 0,
    stage: 'respond',
    state: 'delivered',
    updated: 0,
    revision: 1,
    demo: false,
    backend: 'docker',
    mode: 'research',
    has_plan: false,
    reworks: 0,
    outputs,
  });
  const rows = [
    row('a', 'stock', [
      { ref: 'a@1', kind: 'research' },
      { ref: 'a@2', kind: 'research', withdrawn: true },
      { ref: 'a@3', kind: 'epic' },
    ]),
    row('b', 'memo', [{ ref: 'b@1', kind: 'research' }]),
    row('c', 'stock', undefined),
  ];
  assert.deepEqual(selectable(rows, 'stock', []), ['a@3', 'a@1']);
  assert.deepEqual(selectable(rows, 'stock', ['a@3']), ['a@1']);
  assert.equal(describeRef(rows, 'a@3'), 'a の調査 · a · r3');
  assert.equal(describeRef(rows, '0123456789@4'), '参照資料 · 01234567 · r4');
});

test('デモは、開発を依頼できるデモ用の実行先があるときだけ用意する', () => {
  const demo = sample(catalog);
  assert.ok(demo);
  assert.deepEqual([demo.project, demo.backend, demo.mode], ['stock', 'trial', 'quick']);
  assert.equal(check(demo, settle(catalog, demo)), null);
  assert.equal(sample({ ...catalog, backends: { docker: { kind: 'docker', demo: false } } }), null);
});

test('応答が不明なら同じ依頼として送り直し、409 の後は新しい依頼にする', () => {
  assert.equal(needsNewKey(new ApiError(0, '不明')), false);
  assert.equal(needsNewKey(new ApiError(504, '期限')), false);
  assert.equal(needsNewKey(new ApiError(409, '別の内容')), true);
});

test('最初の画面に入力欄・送信・デモを出し、インラインのスタイルを使わない', () => {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const api: Api = { get: unused, post: unused, text: unused };
  const render = (initialRefs: string[]) =>
    renderToStaticMarkup(
      createElement(NewTask, { api, catalog, initialRefs, onCreated: () => {}, notify: () => {} }),
    );
  const first = render([]);
  assert.match(first, /新しい依頼/);
  assert.match(first, /<textarea[^>]*name="request"/);
  assert.match(first, /type="submit"/);
  assert.match(first, /在庫表示のデモを試す/);
  assert.doesNotMatch(first, /<details[^>]* open=""|style=/);
  const child = render(['a@1']);
  assert.match(child, /この成果から依頼/);
  assert.match(child, /<select[^>]*name="project"[^>]* disabled=""/);
  assert.doesNotMatch(child, /在庫表示のデモを試す/);
});
