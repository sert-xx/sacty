import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { all, attribute, textOf } from './dom';
import { TaskActions } from '@/features/actions';
import { arrangeActions, availableActions } from '@/features/actions/available';
import type { ActionName } from '@/features/actions/contract';
import { foldedActions } from '@/features/actions/folding';
import { TaskDetail } from '@/features/detail';
import type { Api } from '@/lib/api';
import type { Catalog, Detail, Task } from '@/lib/types';

const task = (overrides: Partial<Task> = {}): Task => ({
  id: '0123456789abcdef',
  revision: 5,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: '残数の表示を直す',
    request: '残数を 0 未満にしない',
    mode: 'auto',
    context: 'shared',
    backend: 'local',
    lenses: [],
  },
  created: 0,
  updated: 86_400_000,
  base: 'a'.repeat(40),
  branch: 'main',
  demo: false,
  excluded: 0,
  agent_names: { decide: 'judge' },
  context_digest: 'c'.repeat(64),
  candidate: {
    id: 'v1',
    digest: 'digest-a',
    paths: ['src/stock.mjs'],
    added: 1,
    deleted: 1,
    summary: '下限を設けました。',
  },
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 1,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  ...overrides,
});

const detail = (overrides: Partial<Task>, actions: Detail['actions']): Detail => ({
  task: task(overrides),
  actions,
  history: [],
  decision: { verdict: 'pass' },
});

const issued: Partial<Task> = {
  pr_first: true,
  state: 'published',
  published_url: 'https://github.com/example/shop/pull/7',
  pr_head: 'commit-a',
  pr_status: 'open',
};

const catalog: Catalog = {
  projects: {},
  backends: { local: { kind: 'docker', demo: false } },
  context: 'shared',
  backend: 'local',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'judge',
  manage: false,
  git_profiles: [],
};
const refuse = () => Promise.reject(new Error('描画だけでは通信しません'));
const api: Api = { get: refuse, post: refuse, text: refuse };
const nothing = () => undefined;
const common = { api, catalog, notify: nothing, refresh: nothing, select: nothing, onNew: nothing };

const footer = (view: Detail) =>
  renderToStaticMarkup(createElement(TaskActions, { ...common, detail: view, navigation: { current: null } }));

/** ボタンの名前と、狭い画面で最初は隠れるか。 */
const buttons = (html: string): [label: string, hidden: boolean][] =>
  all(html, 'button').map((button) => [
    textOf(button),
    (attribute(button, 'class') ?? '').split(/\s+/).includes('max-sm:hidden'),
  ]);

test('狭い画面では補助の操作だけをまとめ、次に進める操作と状況の説明は最初から見せる', () => {
  const problem = { code: 'unsure', message: '下限を確認してください' };
  const html = footer(
    detail({ state: 'blocked', candidate: undefined, problem }, ['answer', 'amend', 'replan', 'cancel']),
  );
  assert.deepEqual(buttons(html), [
    ['ほかの操作', false],
    ['条件を変更', true],
    ['進め方を変更', true],
    ['取り消す', true],
    ['回答する', false],
  ]);
  assert.equal(html.match(/role="status"/g)?.length, 1);
  assert.match(html, /aria-expanded="false"/);
  const controls = /aria-controls="([^"]+)"/.exec(html)?.[1];
  assert.ok(controls && html.includes(`<div id="${controls}"`));
});

test('PR の確認では、PR を開くリンクと修正の依頼を残して、照合と保存をまとめる', () => {
  const html = footer(detail(issued, ['reconcile', 'revise']));
  assert.deepEqual(buttons(html), [
    ['ほかの操作', false],
    ['マージ状態を確認', true],
    ['パッチを保存', true],
    ['修正を依頼', false],
  ]);
  const [link] = /<a [^>]*>/.exec(html) ?? [];
  assert.ok(link, 'PR を開くリンクがありません');
  assert.ok(link.includes('/pull/7'));
  assert.ok(!link.includes('max-sm:hidden'));
});

test('操作が少ないときと、ほかに選べる操作がないときは、まとめずに並べる', () => {
  const few: [Partial<Task>, Detail['actions']][] = [
    [{ state: 'running', candidate: undefined }, ['pause', 'cancel']],
    [{ candidate: undefined }, ['cancel']],
    [{ candidate: undefined }, []],
    // 補助の操作しかない。まとめると、何もできないように見える。
    [{ candidate: undefined }, ['amend', 'cancel']],
  ];
  for (const [overrides, actions] of few) {
    const html = footer(detail(overrides, actions));
    assert.doesNotMatch(html, /ほかの操作/, actions.join());
    assert.ok(
      buttons(html).every(([, hidden]) => !hidden),
      actions.join(),
    );
  }
});

test('照合で復旧する PR では、マージ状態の確認を隠さない', () => {
  const folded = (overrides: Partial<Task>): ActionName[] => {
    const view = detail({ ...issued, ...overrides }, ['reconcile', 'revise', 'cancel']);
    return foldedActions(arrangeActions(availableActions(view, true), view.task), view.task, true);
  };
  assert.deepEqual(folded({}), ['reconcile', 'cancel', 'download']);
  const recovering: Partial<Task>[] = [
    { pr_watch_failed: true },
    { pr_status: 'closed' },
    { pr_status: 'changed' },
  ];
  for (const overrides of recovering)
    assert.deepEqual(folded(overrides), ['cancel', 'download'], JSON.stringify(overrides));
});

test('詳細の上部は、題名、状況、更新の順に示し、作成者、著者、対象も残す', () => {
  const base = task({
    created_by: { id: '0123456789abcdef', name: '山田', source: 'oidc' },
    issue_author: { id: '2', name: 'octo', source: 'github' },
  });
  const title = '題'.repeat(180);
  const view = detail({ ...base, input: { ...base.input, title, issue: 4 } }, []);
  const html = renderToStaticMarkup(createElement(TaskDetail, { ...common, detail: view }));
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const parts = [
    title,
    '差分を確認',
    '更新 ',
    'sample',
    'Issue #4',
    '作成者 山田（01234567）',
    'Issue の著者 octo',
  ];
  const places = parts.map((part) => header.indexOf(part));
  assert.ok(!places.includes(-1), JSON.stringify(places));
  assert.deepEqual(
    places,
    [...places].sort((a, b) => a - b),
  );
});
