// 規約を選んでいない依頼が、書いている間に替わった既定の規約で、知らせずに送られないこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import { blank, type Draft, settle, toInput } from '@/features/create/draft';
import { ProjectUpdate } from '@/features/create/project-brief';
import { type Seed, unfinishedFor, UnfinishedStore } from '@/features/create/unfinished';
import {
  advance,
  compare,
  type Confirmation,
  type Shown,
  shownOf,
  updatesBetween,
} from '@/features/create/use-shown';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, NewTaskInput, ProjectPreview } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const catalogOf = (context: string, change: Partial<CatalogProject> = {}): Catalog => ({
  projects: {
    stock: {
      preview: 'p1',
      environments: [],
      pages: [],
      source: '',
      branch: 'main',
      github: 'example/stock',
      contexts: ['base', 'shared'],
      backends: ['docker'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
      ...change,
    },
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false } },
  context,
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
});
const shop: ProjectPreview = {
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {},
  },
};

/** 依頼の画面と同じ渡し方で、見せる内容と送る内容を作る。 */
function screen(catalog: Catalog, change: Partial<Draft> = {}, preview?: ProjectPreview) {
  const draft: Draft = { ...blank(), project: 'stock', request: '直す', ...change };
  const plan = settle(catalog, draft, undefined, preview);
  const now = shownOf(catalog, plan.project, preview, plan.run, draft.context ? '' : plan.context);
  assert.ok(now);
  return { now, draft, sent: toInput(catalog, draft, plan) };
}
const start = (shown: Shown): Confirmation => advance({ shown: null, changes: [], reading: '' }, shown, true);

const told = '既定の規約が base から shared に変わりました。使う規約は「実行の設定・変更範囲」で選べます';

test('規約を選ばずに書いている間に既定が替わったら、1 度止めて示し、確かめた後は今の規約で送る', () => {
  const before = screen(catalogOf('base'));
  assert.equal(before.sent.context, 'base');
  const first = start(before.now);
  assert.equal(compare(first, before.now, true), first);

  // 既定の変更でも、今の既定が許可から外れた場合でも、確認値を返さない前の版でも、同じように止める。
  const cases = [
    catalogOf('shared'),
    catalogOf('base', { contexts: ['shared'] }),
    catalogOf('shared', { preview: undefined }),
  ];
  for (const catalog of cases) {
    const { now, sent } = screen(catalog);
    // 裏で読み直しただけでは、見せたことにしない。
    assert.equal(advance(first, now, true), first);
    const stopped = compare(first, now, true);
    assert.ok(stopped.changes.includes(told));
    assert.equal(advance(stopped, now, true), stopped);
    assert.equal(compare(stopped, now, true), stopped);
    assert.equal(sent.context, 'shared');
    // ほかの理由で断られた後の読み直しでも、押し直す前に示す。
    assert.ok(advance({ ...first, reading: 'read' }, now, true).changes.includes(told));
  }
  // AI を呼び出さない種類でも、規約の名前は依頼に残る。
  const inspecting = screen(catalogOf('shared'), { mode: 'inspect' });
  assert.equal(inspecting.sent.context, 'shared');
  assert.deepEqual(compare(first, inspecting.now, false).changes, [told]);
});

test('規約を選んだとき、作業環境か登録した Git で決まるとき、使う規約が同じときは、既定が替わっても止めない', () => {
  const equipped = { environments: ['node'] };
  const cases: [before: ReturnType<typeof screen>, after: ReturnType<typeof screen>, sent?: string][] = [
    [screen(catalogOf('base'), { context: 'base' }), screen(catalogOf('shared'), { context: 'base' }), 'base'],
    [screen(catalogOf('base', equipped)), screen(catalogOf('shared', equipped)), ''],
    [
      screen(catalogOf('base'), { project: 'shop' }, shop),
      screen(catalogOf('shared'), { project: 'shop' }, shop),
    ],
    // 既定を許可していないプロジェクトは、許可した先頭の規約を使う。
    [
      screen(catalogOf('base', { contexts: ['team'] })),
      screen(catalogOf('shared', { contexts: ['team'] })),
      'team',
    ],
    [screen(catalogOf('base')), screen(catalogOf('base', { contexts: ['base', 'shared', 'team'] })), 'base'],
  ];
  for (const [before, after, sent] of cases) {
    const first = start(before.now);
    assert.equal(compare(first, after.now, true), first);
    assert.equal(after.sent.context, sent);
  }
});

test('止めた後に前の規約を選べば続けて止めず、既定に戻したときは、見せていない規約で送らない', () => {
  const first = start(screen(catalogOf('base')).now);
  const stopped = compare(first, screen(catalogOf('shared')).now, true);
  const back = screen(catalogOf('shared'), { context: 'base' });
  assert.equal(compare(advance(stopped, back.now, true), back.now, true), stopped);
  assert.equal(back.sent.context, 'base');

  // 選んでいる間も、前に見せた既定を忘れない。
  const chosen = advance(first, screen(catalogOf('base'), { context: 'shared' }).now, true);
  assert.equal(chosen, first);
  assert.deepEqual(compare(chosen, screen(catalogOf('shared')).now, true).changes, [told]);

  // 初めから選んでいた人が既定に戻したら、その時の既定を見せたものとし、その後の変更で止める。
  const own = start(screen(catalogOf('base'), { context: 'shared' }).now);
  const reset = advance(own, screen(catalogOf('base')).now, true);
  assert.deepEqual([reset.shown?.context, reset.changes], ['base', []]);
  assert.equal(advance(reset, screen(catalogOf('base')).now, true), reset);
  assert.deepEqual(compare(reset, screen(catalogOf('shared')).now, true).changes, [told]);
});

test('画面を離れている間に既定の規約が替わっても、戻って送る前に示す', () => {
  const store = new UnfinishedStore();
  const seed: Seed = { refs: [], project: 'stock', mode: '' };
  const before = screen(catalogOf('base'));
  store.keep({ ...store.open(seed), project: 'stock', draft: before.draft, shown: before.now });
  const { now } = screen(catalogOf('shared'));
  const resumed = advance({ shown: store.open(seed).shown ?? null, changes: [], reading: '' }, now, true);
  assert.deepEqual(compare(resumed, now, true).changes, [told]);
});

/** 部品を 1 段だけ描き、返した要素を受け取る。DOM がなくても、画面が実際に結び付けた処理を呼べる。 */
function drawn(part: (props: object) => ReactElement, props: object): ReactElement {
  const found: ReactElement[] = [];
  renderToStaticMarkup(
    createElement(() => {
      found.push(part(props));
      return null;
    }),
  );
  const last = found.at(-1);
  assert.ok(last);
  return last;
}

/** before を見た人が、設定が settings に替わった画面で「依頼する」を 1 度押したときに、送った規約。 */
function submitted(settings: Catalog, before: ReturnType<typeof screen>, later: Partial<Draft> = {}) {
  const sent: NewTaskInput['context'][] = [];
  const unused = () => Promise.reject(new Error('送信のほかは通信しない'));
  const api: Api = {
    get: unused,
    text: unused,
    post: (_path, body) => {
      sent.push((body as NewTaskInput).context);
      return new Promise<never>(() => {});
    },
  };
  const store = unfinishedFor(api);
  const entry = store.open({ refs: [], project: 'stock', mode: '' });
  store.keep({ ...entry, project: 'stock', draft: { ...before.draft, ...later }, shown: before.now });
  const page = () =>
    NewTask({
      api,
      catalog: settings,
      initialRefs: [],
      initialProject: 'stock',
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
    });
  const request = drawn(page, {});
  const form = drawn(request.type as (props: object) => ReactElement, request.props as object);
  const { onSubmit } = form.props as { onSubmit: (event: { preventDefault: () => void }) => void };
  onSubmit({ preventDefault: () => {} });
  return sent;
}

test('画面で「依頼する」を押すと、選んでいない規約の既定が替わったときだけ、送らずに止まる', () => {
  const before = screen(catalogOf('base'));
  assert.deepEqual(submitted(catalogOf('shared'), before), []);

  // 既定が同じとき、前から選んでいたとき、見た後に選んだとき、作業環境で決まるときは、そのまま送る。
  assert.deepEqual(submitted(catalogOf('base'), before), ['base']);
  assert.deepEqual(submitted(catalogOf('shared'), screen(catalogOf('base'), { context: 'base' })), ['base']);
  assert.deepEqual(submitted(catalogOf('shared'), before, { context: 'base' }), ['base']);
  const equipped = { environments: ['node'] };
  assert.deepEqual(submitted(catalogOf('shared', equipped), screen(catalogOf('base', equipped))), ['']);
});

test('ほかの変更と一緒に示し、言語を切り替えても、規約の名前を変えずに同じ変更点を読める', () => {
  const first = start(screen(catalogOf('base')).now);
  const { now } = screen(catalogOf('shared', { preview: 'p2', source: 'github' }));
  const { changes, compared } = compare(first, now, true);
  assert.deepEqual([changes.length, changes[1]], [2, told]);
  assert.ok(compared);

  setLanguage('en');
  const english = updatesBetween(...compared);
  assert.equal(
    english[1],
    'The default rules changed from base to shared. You can choose the rules under “Run settings and editable paths”',
  );
  const html = renderToStaticMarkup(createElement(ProjectUpdate, { look: { changes: english }, lost: null }));
  assert.match(html, /role="alert".*its rules.*changed after you checked.*from base to shared.*Submit task/);
  assert.doesNotMatch(html, /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
});
