// 登録できたか分からない依頼を、替わった設定ではなく、送った内容で示すこと。種類の既定が、止まらずに替わらないこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { all, textOf } from './dom';
import { NewTask } from '@/features/create';
import { blank, check, type Draft, edited, settle, toInput } from '@/features/create/draft';
import { checkMode, lostMode } from '@/features/create/kinds';
import { SentRecord } from '@/features/create/sent-record';
import { nameOf, recordOf, type Seed, unfinishedFor, UnfinishedStore } from '@/features/create/unfinished';
import { advance, shownOf } from '@/features/create/use-shown';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, NewTaskInput, ProjectPreview } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const base = (name: string) => ({
  preview: `all-${name}`,
  base: { name, tag: '1', preview: `p-${name}` },
  environments: {},
});
const stock = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  preview: 'p1',
  environments: [],
  runs: { docker: base('first'), edge: base('second') },
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base', 'shared'],
  backends: ['docker', 'edge'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const catalogOf = (change: Partial<Catalog> = {}, project = stock()): Catalog => ({
  projects: { stock: project },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false }, edge: { kind: 'kubernetes', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
  ...change,
});
const shop = (preview: string): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview,
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api: { repository: 'https://github.com/example/shop-api' } },
  },
});
const seed: Seed = { refs: [], project: 'stock', mode: '' };
const written: Draft = { ...blank(), project: 'stock', request: '在庫を直す' };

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

/** 前の設定で見て書いた依頼を、settings に替わった画面で開き直す。sending なら、送って応答を失った後にする。 */
function reopen(settings: Catalog, sending = true, draft = written) {
  const posted: unknown[][] = [];
  const unused = () => Promise.reject(new Error('送信のほかは通信しない'));
  const api: Api = {
    get: unused,
    text: unused,
    post: (_path, body, options) => {
      posted.push([body, options]);
      return new Promise<never>(() => {});
    },
  };
  const before = catalogOf();
  const plan = settle(before, draft);
  const shown = shownOf(before, 'stock', undefined, plan.run, plan.context) ?? undefined;
  const store = unfinishedFor(api);
  const { id } = store.open(seed);
  store.keep({ id, origin: [], project: 'stock', draft, shown });
  const input = toInput(before, draft, plan);
  let key = '';
  if (sending) {
    ({ key } = store.begin(id, input));
    store.fail(id, false);
  }
  const props = {
    api,
    catalog: settings,
    initialRefs: [],
    initialProject: 'stock',
    onCreated: () => {},
    notify: () => {},
    refresh: unused,
  };
  return {
    id,
    input,
    key,
    posted,
    shown,
    store,
    html: () => renderToStaticMarkup(createElement(NewTask, props)),
    submit: () => {
      const request = drawn(() => NewTask(props), {});
      const form = drawn(request.type as (props: object) => ReactElement, request.props as object);
      const { onSubmit } = form.props as { onSubmit: (event: { preventDefault: () => void }) => void };
      onSubmit({ preventDefault: () => {} });
    },
  };
}

/** 表示する記録から見出しとその値を読み、複数の段落を区別する。 */
function rowsOf(html: string): Record<string, string> {
  const labels = all(html, 'dt').map(textOf);
  assert.equal(new Set(labels).size, labels.length);
  const values = all(html, 'dd');
  assert.equal(values.length, labels.length);
  return Object.fromEntries(
    labels.map((label, index) => {
      const value = values[index];
      const paragraphs = all(value, 'p');
      return [label, paragraphs.length ? paragraphs.map(textOf).join(' | ') : textOf(value)];
    }),
  );
}

const recorded = {
  タイトル: '在庫を直す',
  依頼の内容: '在庫を直す',
  プロジェクト: 'stock',
  種類: '依頼文から自動で選ぶ',
  作業環境: '指定していません',
  実行先: 'docker',
  規約: 'base',
};
const edge = catalogOf({ backend: 'edge' });

test('送信の結果が分からない間に設定が替わっても、送った内容だけを示し、同じ内容と key で送り直す', () => {
  const cases: [name: string, settings: Catalog][] = [
    ['既定の実行先', edge],
    ['既定の規約', catalogOf({ context: 'shared' })],
    ['種類の既定', catalogOf({ orchestrator: '' })],
    ['同じ実行先のイメージ', catalogOf({}, stock({ runs: { docker: base('second') } }))],
    ['プロジェクトの内容', catalogOf({}, stock({ preview: 'p2', source_paths: ['second'] }))],
    ['プロジェクトの登録', catalogOf({ projects: {} })],
  ];
  for (const [name, settings] of cases) {
    const { html, input, key, posted, submit } = reopen(settings);
    const page = html();
    assert.deepEqual(rowsOf(page), recorded, name);
    // 今の設定から作る欄、イメージ、説明は出さない。
    assert.doesNotMatch(page, /<select|type="radio"/, name);
    assert.doesNotMatch(page.replace(/<[^>]+>/g, ' '), /edge|shared|second|既定 ·|依頼すると/, name);
    assert.match(page, /同じ内容で送り直す<\/button>.*別の依頼として書き直す<\/button>/, name);
    // 送信ボタンの説明は、画面にあるものだけを指す。
    const [submitButton = ''] = /<button(?=[^>]* type="submit")[^>]*>/.exec(page) ?? [];
    const [, described = ''] = / aria-describedby="([^"]*)"/.exec(submitButton) ?? [];
    assert.ok(described, name);
    for (const part of described.split(' ')) assert.ok(page.includes(` id="${part}"`), `${name}: ${part}`);

    submit();
    assert.deepEqual(posted, [[input, { key }]], name);
  }
});

test('設定が替わっていなければ、送った内容と同じ欄を、止めたまま示す', () => {
  const { html, store, id, input } = reopen(catalogOf());
  const page = html();
  assert.doesNotMatch(page, /送った内容<\/h2>/);
  assert.match(page, /<fieldset disabled="".*在庫を直す<\/textarea>.*既定 · Docker/);
  const sent = store.sent(id);
  assert.ok(sent);
  assert.equal(recordOf(sent, { ...input }), null);
  assert.equal(recordOf(sent, { ...input, run: 'other' }), input);
});

test('別の依頼として書き直すと、今の設定の欄に戻り、替わった既定を示すまで送らない', () => {
  const { html, id, posted, shown, store, submit } = reopen(edge);
  store.separate(id);
  const page = html();
  assert.match(page, /既定 · edge · Kubernetes/);
  assert.doesNotMatch(page, /送った内容<\/h2>/);
  submit();
  assert.deepEqual(posted, []);

  // 書き直すときの読み直しでも、送る前に見せた内容と比べて示す。
  assert.ok(shown);
  const now = shownOf(edge, 'stock', undefined, settle(edge, written).run, 'base');
  assert.deepEqual(advance({ shown, changes: [], reading: 'read' }, now, true).changes, [
    '既定の実行先が docker から edge に変わりました',
  ]);
});

test('入力を止めている間に読めた内容で、送る前に見せた内容の控えを上書きしない', () => {
  const store = new UnfinishedStore();
  const from: Seed = { ...seed, project: 'shop' };
  const entry = { ...store.open(from), project: 'shop', draft: { ...written, project: 'shop' } };
  store.keep({ ...entry, seen: shop('p1') });
  store.begin(entry.id, { project: 'shop' });
  store.fail(entry.id, false);
  store.keep({ ...entry, seen: shop('p2') });
  assert.equal(store.open(from).seen?.preview, 'p1');
  // 書き直しを始めたら、今の内容を見せたものとして控える。
  store.separate(entry.id);
  store.keep({ ...entry, seen: shop('p2') });
  assert.equal(store.open(from).seen?.preview, 'p2');
});

test('記録にある項目は両方の言語で示し、送った値は訳さず、ない項目は補わない', () => {
  const url = 'https://github.com/example/shop-api/issues/3';
  const input: NewTaskInput = {
    project: 'shop',
    mode: 'plan',
    backend: 'edge',
    target: 'api',
    environment: 'node',
    preview: 'p1',
    run: 'r1',
    recipients: [{ provider: 'codex', auth: 'subscription' }],
    lenses: ['acceptance', 'scope'],
    from: ['0123456789@2'],
    allowed_paths: ['src/在庫', 'test'],
    issue_url: url,
  };
  const render = () => renderToStaticMarkup(createElement(SentRecord, { id: 'record', input, rows: [] }));
  const ja = rowsOf(render());
  assert.deepEqual(
    [ja.種類, ja['リポジトリ（作業対象）'], ja.変更可能なパス, ja.追加したレビュー観点],
    ['開発 · 提案を先に承認', 'api', 'src/在庫 | test', '変更範囲'],
  );
  assert.ok(!('規約' in ja) && !('依頼の内容' in ja));

  setLanguage('en');
  const html = render();
  assert.deepEqual(rowsOf(html), {
    Issue: url,
    Project: 'shop',
    Repository: 'api',
    'Referenced results': 'Referenced document · 01234567 · r2',
    'Kind of task': 'Development · approve the plan first',
    Environment: 'node',
    Backend: 'edge',
    'Editable paths': 'src/在庫 | test',
    'Added review perspectives': 'Scope of changes',
    'AI that may receive it': 'Codex (OpenAI, subscription)',
  });
  assert.doesNotMatch(
    html.replaceAll('在庫', ''),
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」]/u,
  );
});

test('種類を選ばずに書いた依頼は、種類の既定が替わったら、開発に替えて送らずに選び直しを待つ', () => {
  const direct = catalogOf({ orchestrator: '' });
  const typed = edited(
    { ...blank(), project: 'stock' },
    settle(catalogOf(), { ...blank(), project: 'stock' }),
    {
      request: '在庫を直す',
      criteria: '負にしない',
    },
  );
  assert.equal(typed.mode, 'ask');
  assert.equal(toInput(catalogOf(), typed, settle(catalogOf(), typed)).mode, 'ask');
  assert.equal(lostMode(typed, settle(direct, typed)), '依頼文から自動で選ぶ');

  const { html, posted, submit } = reopen(direct, false, typed);
  const page = html();
  assert.match(page, /「依頼文から自動で選ぶ」は、このプロジェクトでは今は使えません/);
  assert.doesNotMatch(page, /<input(?=[^>]* type="radio")[^>]* checked=""/);
  submit();
  assert.deepEqual(posted, []);

  // 登録したプロジェクトで唯一の対象が決まっても、種類で止まる。
  const registered = { ...typed, project: 'shop' };
  const plan = settle(direct, registered, undefined, shop('p1'));
  assert.deepEqual([plan.registered?.target, check(registered, plan)], ['api', null]);
  assert.equal(checkMode(registered, plan)?.field, 'mode');
});

test('選んだ種類は替えず、引き継ぐ成果を確かめている間は決めず、本文のない書きかけの名前も変えない', () => {
  const catalog = catalogOf();
  const edit = (draft: Draft, fixed?: string) =>
    edited(draft, settle(catalog, draft, fixed), { paths: 'src' }, fixed);
  assert.equal(edit({ ...written, mode: 'quick' }).mode, 'quick');
  assert.equal(edit({ ...blank(['a@1']) }, '').mode, '');
  assert.equal(edit({ ...blank(['a@1']) }, 'stock').mode, 'ask');
  assert.equal(edit({ ...blank(['a@1']), mode: 'plan' }, 'stock').mode, 'plan');
  assert.equal(edited(written, settle(catalog, written), { mode: 'research' }).mode, 'research');
  assert.equal(nameOf(edit({ ...blank(), project: 'stock' })), '本文は未入力');
});
