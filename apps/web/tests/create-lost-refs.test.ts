// 書いている間か離れている間に統括が外れても、選んだ参照を黙って落として送らず、本人が外せば続けられること。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import { check, type Draft, settle, toInput } from '@/features/create/draft';
import { checkMode } from '@/features/create/kinds';
import { LostSources } from '@/features/create/project-brief';
import { checkRefs, lostRefs } from '@/features/create/sources';
import { type Unfinished, unfinishedFor, type UnfinishedStore } from '@/features/create/unfinished';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, NewTaskInput } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const project: CatalogProject = {
  environments: ['node'],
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
};
const catalog: Catalog = {
  projects: { remote: project, stock: project },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
/** 統括が外れた後の設定。 */
const direct: Catalog = { ...catalog, orchestrator: '' };

const unused = () => Promise.reject(new Error('送信のほかは通信しない'));
function connect() {
  const posted: unknown[][] = [];
  const api: Api = {
    get: unused,
    text: unused,
    post: (_path, body, options) => {
      posted.push([body, options]);
      return new Promise<never>(() => {});
    },
  };
  return { api, posted, store: unfinishedFor(api) };
}
const inputsOf = (posted: unknown[][]) => posted.map(([body]) => body as NewTaskInput);

/** 残っている書きかけ。origin は、成果から始めた依頼の参照元。 */
function write(store: UnfinishedStore, change: Partial<Draft>, origin: string[] = []): Unfinished {
  const entry = store.fresh({ refs: origin, project: 'stock', mode: '' });
  const words = { request: '在庫を直す', criteria: '負にしない', paths: 'src/a' };
  const draft: Draft = { ...entry.draft, project: 'stock', ...words, ...change };
  const next = { ...entry, project: 'stock', draft };
  store.keep(next);
  return next;
}

/** 設定の読み直しか、描いたフォームへの操作。 */
type Step = Catalog | ((form: ReactElement) => void);

const submit: Step = (form) => {
  const { onSubmit } = form.props as { onSubmit: (event: { preventDefault: () => void }) => void };
  onSubmit({ preventDefault: () => {} });
};

function releaseIn(node: ReactNode): (() => void) | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; onRelease?: () => void }>(child)) continue;
    const found = child.type === LostSources ? child.props.onRelease : releaseIn(child.props.children);
    if (found) return found;
  }
  return undefined;
}

const release: Step = (form) => {
  const act = releaseIn(form);
  assert.ok(act, '参照を外す操作がありません');
  // フォーカスは次の描画の後に移す。DOM がないので、予約だけを受け取る。
  const value = { requestAnimationFrame: () => 0 };
  Object.defineProperty(globalThis, 'window', { value, configurable: true });
  try {
    act();
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
  }
};

/** 「ほかの書きかけ」から entry を開いた画面で、steps を順に行った後の表示。入力の状態は、設定が替わっても残す。 */
function play(api: Api, entry: Unfinished, first: Catalog, steps: Step[] = [], initialRefs: string[] = []) {
  const drawn: ReactElement[] = [];
  function Screen() {
    const [turn, setTurn] = useState(0);
    const [settings, setSettings] = useState(first);
    const request: ReactElement = NewTask({
      api,
      catalog: settings,
      initialRefs,
      initialProject: 'stock',
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
    });
    const props = request.props as { opened: object };
    const opened = { ...props.opened, unfinished: entry, resumed: true, switched: true };
    const form = (request.type as (props: object) => ReactElement)({ ...props, opened });
    drawn.push(form);
    const step = steps[turn];
    if (step) {
      setTurn(turn + 1);
      if (typeof step === 'function') step(form);
      else setSettings(step);
    }
    return null;
  }
  renderToStaticMarkup(createElement(Screen));
  const last = drawn.at(-1);
  assert.ok(last);
  return renderToStaticMarkup(last);
}

const notice = /参照する成果は、今の設定では使えません<\/p>/;
const stopped = /role="alert"[^>]*>参照する成果は、今の設定では使えません。「参照を外して続ける」を選んでから/;
const kept = /<textarea[^>]* name="request"[^>]*>在庫を直す<\/textarea>/;
const chosenIn = (html: string) =>
  /<input(?=[^>]* type="radio")(?=[^>]* checked="")[^>]* value="([^"]+)"/.exec(html)?.[1];

test('自分で足した参照は、書いている間に統括が外れたら、外すまで送らず、外すとほかの入力のまま送る', () => {
  const { api, posted, store } = connect();
  const entry = write(store, { mode: 'plan', refs: ['b@1', 'a@2'] });
  const unnoticed = settle(direct, entry.draft);
  // ほかの点検には止まらず、送る内容からは参照だけが消える。
  assert.deepEqual([check(entry.draft, unnoticed), checkMode(entry.draft, unnoticed)], [null, null]);
  assert.ok(!('from' in toInput(direct, entry.draft, unnoticed)));

  assert.doesNotMatch(play(api, entry, catalog), notice);
  const held = play(api, entry, catalog, [direct, submit]);
  for (const shown of [notice, stopped, kept, /参照資料 · b · r1/, /参照資料 · a · r2/])
    assert.match(held, shown);
  assert.match(held, /<button(?=[^>]* name="refs")[^>]*>参照を外して続ける<\/button>/);
  assert.deepEqual(posted, []);

  const released = play(api, entry, catalog, [direct, submit, release]);
  assert.match(released, kept);
  assert.doesNotMatch(released, /参照する成果は、今の設定では使えません/);
  assert.equal(chosenIn(released), 'plan');
  assert.deepEqual(posted, []);

  play(api, entry, catalog, [direct, submit, release, submit]);
  const rest = { ...entry.draft, refs: [] };
  assert.deepEqual(inputsOf(posted), [toInput(direct, rest, settle(direct, rest))]);
});

test('成果から始めた書きかけを統括のない設定で開き直しても、外して続けられ、プロジェクトと種類を替えない', () => {
  for (const mode of ['plan', '']) {
    const { api, posted, store } = connect();
    const entry = write(store, { mode }, ['a@1']);
    const held = play(api, entry, direct, [submit]);
    for (const shown of [notice, stopped, kept, /参照を外すと、読む範囲/]) assert.match(held, shown);
    assert.match(held, /<select(?=[^>]* name="project")[^>]* disabled=""/);
    assert.deepEqual(posted, []);

    const released = play(api, entry, direct, [release, submit]);
    assert.match(released, /<h1[^>]*>新しい依頼<\/h1>/);
    assert.match(released, kept);
    assert.match(released, /<option value="stock" selected="">/);
    assert.doesNotMatch(released, /<select(?=[^>]* name="project")[^>]* disabled=""/);
    const sent = inputsOf(posted).map(({ from, mode: kind, project: name }) => [name, kind, from]);
    // 種類を選ばずに書いた依頼は、統括のない設定の既定に替えず、選び直しを待つ。
    assert.deepEqual(sent, mode ? [['stock', 'plan', undefined]] : []);
    if (!mode) assert.match(released, /「依頼文から自動で選ぶ」は、このプロジェクトでは今は使えません/);
  }
});

test('外す前に統括が戻れば、止めた理由を残さず、選んだ参照をそのまま送る', () => {
  const { api, posted, store } = connect();
  const entry = write(store, { mode: 'plan', refs: ['a@1'] });
  const back = play(api, entry, catalog, [direct, submit, catalog]);
  assert.doesNotMatch(back, /参照する成果は、今の設定では使えません/);
  assert.deepEqual(posted, []);
  play(api, entry, catalog, [direct, submit, catalog, submit]);
  assert.deepEqual(
    inputsOf(posted).map(({ from }) => from),
    [['a@1']],
  );
});

test('送った依頼は同じ内容と key で送り直し、別の依頼として書き直すときに参照を確かめる', () => {
  const { api, posted, store } = connect();
  const entry = write(store, { mode: 'plan', refs: ['a@1'] });
  const input = toInput(catalog, entry.draft, settle(catalog, entry.draft));
  const { key } = store.begin(entry.id, input);
  store.fail(entry.id, false);
  const record = play(api, entry, direct, [submit]);
  assert.match(record, /送った内容<\/h2>.*参照資料 · a · r1/);
  assert.doesNotMatch(record, notice);
  assert.deepEqual(posted, [[input, { key }]]);

  store.fail(entry.id, false);
  store.separate(entry.id);
  assert.match(play(api, entry, direct, [submit]), notice);
  assert.equal(posted.length, 1);
});

test('参照を送らない作業環境の確認は止めず、残した本文を続けるときに知らせる', () => {
  const { api, posted, store } = connect();
  const entry = write(store, { mode: 'prepare', refs: ['a@1'] });
  assert.doesNotMatch(play(api, entry, direct, [submit]), notice);
  assert.deepEqual(inputsOf(posted), [toInput(direct, entry.draft, settle(direct, entry.draft))]);
  store.complete(entry.id);
  const [rest] = store.others(0);
  assert.deepEqual(rest.draft.refs, ['a@1']);
  assert.match(play(api, rest, direct), notice);
});

test('成果から開いた画面では案内を重ねず、参照がなければ何も出さない', () => {
  const { api, store } = connect();
  const entry = write(store, { mode: 'plan' }, ['a@1']);
  const general = /成果を引き継いだ依頼を作れません/;
  const held = play(api, entry, catalog, [direct], ['a@1']);
  assert.match(held, notice);
  assert.doesNotMatch(held, general);
  const released = play(api, entry, catalog, [direct, release], ['a@1']);
  assert.match(released, general);
  assert.doesNotMatch(released, notice);

  assert.doesNotMatch(play(api, write(store, { mode: 'plan' }), direct), notice);
  assert.equal(checkRefs(lostRefs(direct, { refs: [] }, { preparing: false })), null);
});

test('案内、操作、送信を止めた理由は、本文を変えずに今の言語で読める', () => {
  const problem = checkRefs(['a@1']);
  assert.ok(problem);
  assert.match(problem.message, /^参照する成果は、今の設定では使えません/);
  setLanguage('en');
  assert.match(problem.message, /^The referenced results cannot be used .* “Submit task” again\.$/);

  const { api, posted, store } = connect();
  const held = play(api, write(store, { mode: 'plan' }, ['a@1']), direct, [submit]);
  for (const shown of [
    />The referenced results cannot be used with the current settings<\/p>/,
    />Referenced document · a · r1<\/li>/,
    />Remove references and continue<\/button>/,
    /Once you remove the references, this shows/,
    kept,
  ])
    assert.match(held, shown);
  assert.ok(held.includes(problem.message));
  assert.deepEqual(posted, []);
});
