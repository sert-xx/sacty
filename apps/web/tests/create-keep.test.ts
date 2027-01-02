// プロジェクトを続けて替えても、消えた入力の知らせを失わず、前の値は戻さないこと。デモで書き換えた内容を消さないこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import {
  blank,
  changeProject,
  type Draft,
  type Dropped,
  droppedFrom,
  droppedNote,
  sample,
  settle,
  toInput,
} from '@/features/create/draft';
import { rewritten, type Seed, unfinishedFor, UnfinishedStore } from '@/features/create/unfinished';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base'],
  backends: ['docker'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const catalog: Catalog = {
  projects: {
    remote: project({ github: 'example/remote' }),
    stock: project({ backends: ['docker', 'trial'] }),
    warehouse: project({ environments: ['node'] }),
  },
  backends: { docker: { kind: 'docker', demo: false }, trial: { kind: 'docker', demo: true } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const seed: Seed = { refs: [], project: 'stock', mode: '' };

test('a bundle locks one draft, reuses a lost submission key and keeps unsent conditions', () => {
  for (const criteria of ['', '品切れを表示']) {
    const store = new UnfinishedStore();
    const entry = store.open(seed);
    store.keep({ ...entry, project: 'stock', draft: draft({ request: '直す', criteria }) });
    const key = store.beginBundle(entry.id, 'two targets');
    assert.ok(key);
    assert.equal(store.beginBundle(entry.id, 'duplicate'), undefined);
    assert.notEqual(store.open(seed).id, entry.id);
    store.finishBundle(entry.id, false);
    assert.equal(store.open(seed).id, entry.id);
    assert.equal(store.beginBundle(entry.id, 'two targets'), key);
    store.finishBundle(entry.id, true);
    assert.notEqual(store.open(seed).id, entry.id);
    assert.equal(store.open(seed).draft.criteria, criteria);
    assert.equal(store.open(seed).draft.request, criteria ? '直す' : '');
  }
});

/** 画面と同じ順に、プロジェクトを続けて替える。edits は、替えた後に入力した内容。 */
function move(first: Draft, ...steps: [name: string, edits?: Partial<Draft>][]) {
  let now = first;
  let dropped: Dropped | undefined;
  for (const [name, edits] of steps) {
    const next = changeProject(now, name);
    dropped = droppedFrom(now, next, dropped);
    now = { ...next, ...edits };
  }
  return { now, note: dropped ? droppedNote(dropped, now) : '' };
}

test('続けて替えても、元のプロジェクトに戻しても、消えた入力を知らせ、前の値は送らない', () => {
  const first = draft({ request: '直す', paths: 'src/a', environment: 'node', backend: 'trial' });
  for (const steps of [['remote'], ['remote', 'stock'], ['remote', 'warehouse', 'stock']]) {
    const { note, now } = move(first, ...steps.map((name): [string] => [name]));
    assert.match(note, /変更可能なパス、作業環境、実行先は引き継いでいません/, steps.join());
    assert.deepEqual([now.request, now.paths, now.environment, now.backend], ['直す', '', '', '']);
    const sent = toInput(catalog, now, settle(catalog, now));
    assert.deepEqual([sent.allowed_paths, sent.environment, sent.backend], [[], undefined, 'docker']);
  }
});

test('途中で入力した分も、替えて消えたら前の分に加えて知らせる', () => {
  const { note } = move(draft({ paths: 'src/a' }), ['warehouse', { environment: 'node' }], ['remote']);
  assert.match(note, /変更可能なパス、作業環境は引き継いでいません/);
  setLanguage('en');
  assert.match(
    move(draft({ paths: 'src/a' }), ['warehouse', { environment: 'node' }], ['remote']).note,
    /^Not carried over when you changed the project: editable paths, environment\. Enter them again/,
  );
});

test('入力し直したものと、消えていないものは、引き継がなかったとは言わない', () => {
  const first = draft({ paths: 'src/a', context: 'base' });
  assert.match(move(first, ['remote', { paths: 'lib' }]).note, /替えたため、規約は引き継いでいません/);
  assert.equal(move(draft({ request: '直す' }), ['remote'], ['stock']).note, '');
  // 残った URL や、最初の選択で残ったパスを、後で本人が消した。
  const issue = 'https://github.com/example/remote/issues/7';
  assert.equal(move(draft({ source: 'issue', issue }), ['remote', { issue: '' }]).note, '');
  assert.equal(move({ ...blank(), paths: 'src' }, ['stock', { paths: '' }]).note, '');
  // 番号の代わりに入れた URL は、次に替えても残る。
  const numbered = draft({ source: 'issue', issue: '42' });
  assert.equal(move(numbered, ['remote', { issue }], ['stock']).note, '');
});

const screen = (change: Partial<Draft>, dropped?: Dropped): string => {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const api: Api = { get: unused, post: unused, text: unused };
  const store = unfinishedFor(api);
  const entry = store.open(seed);
  store.keep({ ...entry, project: 'stock', draft: { ...entry.draft, ...change }, dropped });
  return renderToStaticMarkup(
    createElement(NewTask, {
      api,
      catalog,
      initialRefs: [],
      initialProject: 'stock',
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
    }),
  );
};

test('開き直した画面でも、選択欄の下と、閉じた変更範囲の欄で知らせる', () => {
  const before = draft({ request: '直す', paths: 'src/a' });
  const dropped = droppedFrom(before, changeProject(before, 'remote'));
  const lost = screen({ request: '直す' }, dropped);
  assert.match(lost, /role="status"[^>]*>プロジェクトを替えたため、変更可能なパスは引き継いでいません/);
  assert.match(lost, /実行の設定・変更範囲<\/span><span[^>]*>変更可能なパスは引き継いでいません<\/span>/);
  assert.doesNotMatch(lost, /src\/a/);

  const again = screen({ request: '直す', paths: 'lib' }, dropped);
  assert.match(again, /変更できるパスを 1 件に限定/);
  assert.doesNotMatch(again, /引き継いでいません/);
  assert.doesNotMatch(screen({ request: '直す' }), /引き継いでいません/);
});

test('見本のままのデモは残さず、書き換えたデモだけを残すものとする', () => {
  const example = sample(catalog);
  assert.ok(example);
  assert.equal(rewritten({ ...example }, example), false);
  // 選択欄だけの違いは、ほかの書きかけと同じく数えない。
  assert.equal(rewritten({ ...example, project: 'remote', backend: '', mode: 'plan' }, example), false);
  const changes: Partial<Draft>[] = [
    { request: '自分の依頼' },
    { criteria: '自分の条件' },
    { paths: 'src/a' },
    { issue: '42' },
    { refs: ['a@1'] },
  ];
  for (const change of changes)
    assert.equal(rewritten({ ...example, ...change }, example), true, Object.keys(change).join());
});

test('書き換えたデモから白紙に移っても、ほかの書きかけから続けられる', () => {
  const example = sample(catalog);
  assert.ok(example);
  const mine = { ...example, request: '自分の依頼', criteria: '自分の条件' };
  assert.match(screen(mine), /自分の依頼<\/textarea>.*デモをやめる<\/button>/);

  const store = new UnfinishedStore();
  const entry = store.open(seed);
  store.keep({ ...entry, project: example.project, draft: mine });
  const next = store.fresh(seed);
  assert.deepEqual([next.draft.request, next.draft.title, next.draft.criteria], ['', '', '']);
  assert.deepEqual(
    store.others(next.id).map((other) => [other.id, other.draft.request, other.draft.criteria]),
    [[entry.id, '自分の依頼', '自分の条件']],
  );
});
