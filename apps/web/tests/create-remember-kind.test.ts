// 種類を控えないまま書いてある依頼が、統括が外れたときに、選び直しを求めずに開発へ替わらないこと。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement, type ReactElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import { blank, changeProject, check, type Draft, edited, settle, toInput } from '@/features/create/draft';
import { checkMode, lostMode } from '@/features/create/kinds';
import { rememberKind, type Seed, unfinishedFor, type UnfinishedStore } from '@/features/create/unfinished';
import type { Api } from '@/lib/api';
import type { Catalog } from '@/lib/types';

const catalog: Catalog = {
  projects: {
    stock: {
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
    },
  },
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

const origin = ['a@1'];
const words = { request: '続きを進める', criteria: '負にしない' };
/** 引き継ぐ成果を確かめている間の入力。 */
const typing = (change: Partial<Draft>): Draft => {
  const empty = blank(origin);
  return edited(empty, settle(catalog, empty, ''), change, '');
};
/** 成果を確かめられた時の入力。mode は、その成果に合う種類の初期値。 */
const confirmed = (typed: Draft, mode = '', settings = catalog, fixed = 'stock'): Draft => {
  const draft = { ...typed, mode: typed.mode || mode };
  return rememberKind(draft, origin, settle(settings, draft, fixed), fixed);
};

test('成果を確かめている間だけに書いた依頼も、統括が外れたら、開発に替えずに選び直しを待つ', () => {
  const typed = typing(words);
  assert.equal(typed.mode, '');
  // 控えないままだと、どの点検にも止まらず、条件に沿ってすぐに実装する依頼になる。
  const unnoticed = settle(direct, typed, 'stock');
  assert.deepEqual(
    [unnoticed.mode, check(typed, unnoticed), checkMode(typed, unnoticed)],
    ['auto', null, null],
  );

  // 確かめたのと同時に統括が外れても、開いた時の既定を控える。
  for (const settings of [catalog, direct]) {
    const kept = confirmed(typed, '', settings);
    assert.deepEqual([kept.mode, kept.request, kept.refs], ['ask', words.request, origin]);
    assert.equal(checkMode(kept, settle(direct, kept, 'stock'))?.field, 'mode');
    // 統括があれば、控える前と同じ内容を送る。
    const sent = toInput(catalog, kept, settle(catalog, kept, 'stock'));
    assert.deepEqual(sent, toInput(catalog, typed, settle(catalog, typed, 'stock')));
    assert.deepEqual([sent.mode, sent.from], ['ask', origin]);
  }
});

test('提案を引き継ぐ依頼では提案を控え、確かめている間に選んだ種類は替えない', () => {
  const kept = confirmed(typing(words), 'plan');
  assert.equal(kept.mode, 'plan');
  // 読み直した時に提案でなくなっていても、統括が外れても、見せた種類のまま送る。
  assert.equal(confirmed(kept).mode, 'plan');
  const plan = settle(direct, kept, 'stock');
  assert.deepEqual([plan.mode, checkMode(kept, plan)], ['plan', null]);
  for (const mode of ['', 'plan'])
    assert.equal(confirmed(typing({ ...words, mode: 'research' }), mode).mode, 'research');
});

test('書く前と、成果を確かめている間は、種類を決めない', () => {
  const typed = typing(words);
  assert.equal(rememberKind(typed, origin, settle(catalog, typed, ''), ''), typed);
  for (const mode of ['', 'plan']) {
    const empty: Draft = { ...blank(origin), mode };
    for (const settings of [catalog, direct])
      assert.equal(rememberKind(empty, origin, settle(settings, empty, 'stock'), 'stock'), empty);
  }
  // 何も書いていなければ、設定の既定に従い、選び直しを求めない。
  const empty = blank(origin);
  assert.equal(lostMode(empty, settle(direct, empty, 'stock')), '');
});

test('成果の元のプロジェクトが設定になくても、控えた種類と本文を、選び直したプロジェクトに引き継ぐ', () => {
  const kept = confirmed(typing(words), '', catalog, 'removed');
  assert.deepEqual([kept.project, kept.mode], ['', 'ask']);
  const moved = changeProject(changeProject(kept, 'removed'), 'stock');
  assert.deepEqual([moved.request, moved.mode, moved.refs], [words.request, 'ask', []]);
  assert.equal(check(moved, settle(catalog, moved)), null);
  assert.equal(checkMode(moved, settle(direct, moved))?.field, 'mode');
});

const seed: Seed = { refs: [], project: 'stock', mode: '' };

/** 開いたままの画面で、設定を順に替える。DOM がないので、最後に描いたフォームの処理を直接呼ぶ。 */
function watch(settings: Catalog[], prepare: (store: UnfinishedStore) => void = () => {}) {
  const posted: unknown[] = [];
  const unused = () => Promise.reject(new Error('送信のほかは通信しない'));
  const api: Api = {
    get: unused,
    text: unused,
    post: (_path, body) => {
      posted.push(body);
      return new Promise<never>(() => {});
    },
  };
  prepare(unfinishedFor(api));
  const drawn: ReactElement[] = [];
  function Screen() {
    const [turn, setTurn] = useState(0);
    const request: ReactElement = NewTask({
      api,
      catalog: settings[turn],
      initialRefs: [],
      initialProject: 'stock',
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
    });
    // 同じ部品の中で描き、設定を替えても入力の状態を残す。
    drawn.push((request.type as (props: object) => ReactElement)(request.props as object));
    if (turn < settings.length - 1) setTurn(turn + 1);
    return null;
  }
  renderToStaticMarkup(createElement(Screen));
  const last = drawn.at(-1);
  assert.ok(last);
  const { onSubmit } = last.props as { onSubmit: (event: { preventDefault: () => void }) => void };
  const html = renderToStaticMarkup(last);
  onSubmit({ preventDefault: () => {} });
  const [, chosen] = /<input(?=[^>]* type="radio")(?=[^>]* checked="")[^>]* value="([^"]+)"/.exec(html) ?? [];
  return { chosen, html, posted: posted as { mode?: string }[] };
}

/** 本文を書いたまま作業環境の確認だけを送り、本文を種類のない書きかけとして残す。 */
const leave = (store: UnfinishedStore) => {
  const entry = store.open(seed);
  const draft: Draft = { ...entry.draft, ...words, mode: 'prepare' };
  store.keep({ ...entry, project: 'stock', draft });
  store.begin(entry.id, toInput(catalog, draft, settle(catalog, draft)));
  store.complete(entry.id);
  const [rest] = store.others(0);
  assert.deepEqual([rest.draft.request, rest.draft.mode], [words.request, '']);
};

test('残した本文を開いている間に統括が外れたら、画面は種類の選び直しを求め、送らない', () => {
  const same = watch([catalog, catalog], leave);
  assert.equal(same.chosen, 'ask');
  assert.deepEqual(
    same.posted.map(({ mode }) => mode),
    ['ask'],
  );

  const changed = watch([catalog, direct], leave);
  assert.equal(changed.chosen, undefined);
  assert.match(changed.html, /「依頼文から自動で選ぶ」は、このプロジェクトでは今は使えません/);
  assert.match(changed.html, /<textarea[^>]*name="request"[^>]*>続きを進める<\/textarea>/);
  assert.deepEqual(changed.posted, []);
});

test('何も書いていない画面では、統括が外れたら、選び直しを求めずに新しい既定を見せる', () => {
  const { chosen, html, posted } = watch([catalog, direct]);
  assert.equal(chosen, 'auto');
  assert.doesNotMatch(html, /種類を選び直してください/);
  assert.deepEqual(posted, []);
});
