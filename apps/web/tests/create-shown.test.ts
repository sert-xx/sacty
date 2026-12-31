import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blank, type Draft, draftNote, isOutdated, settle, toInput } from '@/features/create/draft';
import { outcomeOf } from '@/features/create/outcome';
import { ProjectReread, ProjectUpdate } from '@/features/create/project-brief';
import { changesBetween, targetPlace } from '@/features/create/registered';
import { type Seed, UnfinishedStore } from '@/features/create/unfinished';
import { checkNote, follow } from '@/features/create/use-project';
import {
  advance,
  compare,
  type Confirmation,
  type Shown,
  shownOf,
  updatesBetween,
} from '@/features/create/use-shown';
import { ApiError } from '@/lib/api';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  preview: 'p1',
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: 'example/stock',
  contexts: ['base'],
  backends: ['docker'],
  source_paths: ['src'],
  allowed_paths: ['src'],
  max_files: 0,
  max_lines: 0,
  ...change,
});

const codex: CatalogRecipient = { provider: 'codex', auth: 'subscription' };
const claude: CatalogRecipient = { provider: 'claude', auth: 'api-key' };

const catalogOf = (change: Partial<CatalogProject> = {}, recipients?: CatalogRecipient[]): Catalog => ({
  projects: { stock: project(change), memo: project({ source: 'notes', github: '', preview: 'm1' }) },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false } },
  recipients,
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
});
const repository = 'https://github.com/example/shop-api';
const shop = (change: Partial<ProjectPreview> = {}): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api: { repository, source_paths: ['src'] } },
  },
  ...change,
});

const draft = (change: Partial<Draft> = {}): Draft => ({
  ...blank(),
  project: 'stock',
  request: '直す',
  ...change,
});
const send = (catalog: Catalog, change: Partial<Draft> = {}) => {
  const value = draft(change);
  return toInput(catalog, value, settle(catalog, value));
};
const shown = (catalog: Catalog, name = 'stock'): Shown => {
  const found = shownOf(catalog, name);
  assert.ok(found);
  return found;
};
const updates = (before: Partial<CatalogProject>, after: Partial<CatalogProject>) =>
  updatesBetween(shown(catalogOf(before)), shown(catalogOf(after)), true);

test('設定に直接書いたプロジェクトへは、見せた時の確認値を添え、返さない前の版では付けない', () => {
  const sent = send(catalogOf({}, [codex]));
  assert.deepEqual([sent.preview, sent.recipients], ['p1', [codex]]);
  assert.equal(send(catalogOf(), { mode: 'inspect' }).preview, 'p1');
  assert.equal(send(catalogOf(), { project: 'memo' }).preview, 'm1');
  assert.ok(!('preview' in send(catalogOf({ preview: undefined }))));
  // Git で登録したものは、一覧ではなく、読んだ内容の確認値だけを送る。
  assert.equal(shownOf(catalogOf(), 'shop'), null);
  assert.equal(shownOf(catalogOf(), 'constructor'), null);
});

test('読む場所、範囲、PR の扱いの変更点を示し、確認値が同じなら止めない', () => {
  assert.deepEqual(updates({}, { preview: 'p2', source: 'github' }), [
    'コードを読む場所が「GitHub の example/stock · main」に変わりました',
  ]);
  assert.match(updates({}, { preview: 'p2', pr_first: true }).join(), /example\/stock のドラフト PR/);
  assert.deepEqual(updates({}, { preview: 'p2', source_paths: [], allowed_paths: ['src'] }), [
    '今の取得範囲はリポジトリ全体です',
  ]);
  assert.deepEqual(updates({}, { preview: 'p2', allowed_paths: ['src', 'tests'] }), [
    '今の変更範囲は src、tests です',
  ]);
  assert.deepEqual(updates({}, { preview: 'p2', source: 'notes', github: '' }), [
    'コードを読まない、資料だけのプロジェクトに変わりました',
  ]);
  assert.match(updates({ source: 'notes' }, { preview: 'p2' })[0], /「サービス側のローカル Git · main」/);
  assert.deepEqual(updates({}, { preview: 'p2', max_files: 8, backends: [] }), [
    '変更の上限が 8 ファイルに変わりました',
    '選べる実行先がなくなりました',
  ]);
  // 画面で違いを示せなくても、確認値が違えば止める。
  assert.deepEqual(updates({}, { preview: 'p2' }), ['プロジェクトの設定が変わりました']);
  assert.deepEqual(updates({}, { contexts: ['base', 'more'] }), []);
});

test('確認値を返さない前の版では止めず、返し始めただけなら変わったとは言わない', () => {
  const old = { preview: undefined };
  assert.deepEqual(updates(old, { ...old, source: 'github' }), []);
  assert.deepEqual(updates(old, {}), []);
  assert.deepEqual(updates({}, old), []);
  assert.equal(updates(old, { source: 'github' }).length, 1);
});

test('AI の送信先の変更は、AI を呼び出す依頼でだけ示す', () => {
  const between = (before?: CatalogRecipient[], after?: CatalogRecipient[], sending = true) =>
    updatesBetween(shown(catalogOf({}, before)), shown(catalogOf({}, after)), sending);
  assert.match(between([codex], [codex, claude]).join(), /AI の送信先が Codex.*Claude Code.*に変わりました/);
  assert.deepEqual(between([codex], []), ['AI の送信先がなくなりました']);
  assert.deepEqual(between([codex], [claude], false), []);
  assert.deepEqual(between(undefined, [codex]), []);
});

const start: Confirmation = { shown: null, changes: [], reading: '' };

test('書いている間に裏で設定が替わったら、1 度止めて示し、確かめた後は今の確認値で送る', () => {
  const before = shown(catalogOf());
  const now = shown(catalogOf({ preview: 'p2', pr_first: true }));
  const first = advance(start, before, true);
  assert.equal(first.shown, before);
  assert.equal(compare(first, before, true), first);

  // 裏で読み直しただけでは、見せたことにしない。
  assert.equal(advance(first, now, true), first);
  const stopped = compare(first, now, true);
  assert.equal(stopped.changes.length, 1);
  assert.equal(compare(stopped, now, true), stopped);
  assert.equal(send(catalogOf({ preview: 'p2', pr_first: true })).preview, 'p2');

  // 確かめる間に、もう一度替わった。
  const again = compare(stopped, shown(catalogOf({ preview: 'p3', source: 'github', pr_first: true })), true);
  assert.match(again.changes.join(), /GitHub の example\/stock/);
});

test('断られた後は読めた内容の変更点を押し直す前に示し、読めるまでは見せた内容を改めない', () => {
  const before = shown(catalogOf());
  const now = shown(catalogOf({ preview: 'p2', source: 'github' }));
  for (const reading of ['loading', 'failed'] as const) {
    const waiting: Confirmation = { shown: before, changes: [], reading };
    assert.equal(advance(waiting, now, true), waiting);
  }
  const read = advance({ shown: before, changes: [], reading: 'read' }, now, true);
  assert.deepEqual([read.shown, read.changes.length, read.reading], [now, 1, '']);
  // 替わっていなければ、送り直せる状態に戻すだけにする。
  assert.deepEqual(advance({ shown: before, changes: [], reading: 'read' }, before, true), {
    shown: before,
    changes: [],
    reading: '',
  });
});

test('別のプロジェクトを選んだら比べず、設定から消えている間は見せた内容を残す', () => {
  const stock: Confirmation = { shown: shown(catalogOf()), changes: ['変更点'], reading: '' };
  const memo = shown(catalogOf(), 'memo');
  assert.deepEqual(advance(stock, memo, true), { shown: memo, changes: [], reading: '' });
  assert.equal(advance(stock, null, true), stock);
});

test('見せた内容を書きかけと一緒に残し、離れている間の変更を送る前と読み直した時に示す', () => {
  const store = new UnfinishedStore();
  const from: Seed = { refs: [], project: 'stock', mode: '' };
  const before = shown(catalogOf());
  store.keep({ ...store.open(from), project: 'stock', draft: draft(), shown: before });
  const opened = store.open(from);
  assert.deepEqual([opened.draft.request, opened.shown], ['直す', before]);
  const now = shown(catalogOf({ preview: 'p2', source: 'github' }));
  const resumed = advance({ ...start, shown: opened.shown ?? null }, now, true);
  assert.equal(compare(resumed, now, true).changes.length, 1);

  const kept = { key: '', project: 'shop', seen: shop(), changes: [] };
  const next = { key: 'shop#0', project: 'shop', preview: shop({ preview: 'p2', local: ['api'] }) };
  assert.equal(follow(kept, next).changes.length, 1);
  assert.deepEqual(follow({ ...kept, project: '', seen: undefined }, next).changes, []);
});

/** 設定に直接書いた stock を、同じ名前のまま Git での登録に替えた設定。 */
const moved: Catalog = { ...catalogOf(), projects: {}, registered: { stock: { url: shop().url } } };
const registeredAs = (name: string, recipients = [codex]): Shown => {
  const found = shownOf(moved, name, shop({ recipients }));
  assert.ok(found);
  return found;
};
const direct = shown(catalogOf({ pr_first: true }, [codex]));
const registered = registeredAs('stock');

test('同じ名前のまま登録の方法が替わったら、どちらの向きでも 1 度だけ止め、新しい作業先を示す', () => {
  const cases: [before: Shown, now: Shown, told: RegExp][] = [
    [direct, registered, /Git（https:\/\/github\.com\/example\/shop）の定義.*書き込み先を確かめて/],
    [registered, direct, /運用設定に直接書いた.*ローカル Git · main.*example\/stock のドラフト PR/],
  ];
  for (const [before, now, told] of cases) {
    const first = advance(start, before, true);
    assert.deepEqual([first.shown, first.changes], [before, []]);
    // 裏で替わっただけでは見せたことにせず、送る前に元へ戻れば止めない。
    assert.equal(advance(first, now, true), first);
    assert.equal(compare(first, before, true), first);

    const stopped = compare(first, now, true);
    assert.match(stopped.changes.join(), told);
    assert.equal(advance(stopped, now, true), stopped);
    assert.equal(compare(stopped, now, true), stopped);
    // 確かめた後に戻ったら、また別の作業先になるので止める。
    assert.notEqual(compare(stopped, before, true), stopped);
  }
  const value = draft();
  const plan = settle(moved, value, undefined, shop({ preview: 'r1' }));
  assert.equal(toInput(moved, value, plan).preview, 'r1');
  const notes = shown(catalogOf({ source: 'notes', github: '' }, [codex]));
  assert.deepEqual(updatesBetween(registered, notes, true), [
    'プロジェクトの登録が、運用設定に直接書いたものに変わりました。コードを読まない、資料だけのプロジェクトです',
  ]);
});

test('Git で登録したもの同士と、別の名前の選び直しでは、登録の方法が替わったとは言わない', () => {
  const same = shownOf(moved, 'stock', shop({ preview: 'p2', recipients: [claude] }));
  assert.ok(same);
  assert.deepEqual(updatesBetween(registered, same, true), []);
  const other = registeredAs('shop');
  for (const reading of ['', 'read'] as const) {
    const picked = (before: Shown, now: Shown) =>
      advance({ shown: before, changes: ['変更点'], reading }, now, true);
    assert.deepEqual(picked(direct, other), { shown: other, changes: [], reading: '' });
    assert.deepEqual(picked(other, direct), { shown: direct, changes: [], reading: '' });
  }
});

test('断られた後と確認中に押した後は、登録の方法の変更を、読めた時に 1 度だけ示す', () => {
  const waiting: Confirmation = { shown: direct, changes: [], reading: 'read' };
  assert.equal(advance(waiting, null, true), waiting);
  // Git から読めていれば、設定の読み直しが遅れたか失敗しても待たせない。
  for (const reading of ['loading', 'failed', 'read'] as const) {
    const read = advance({ ...waiting, reading }, registered, true);
    assert.deepEqual([read.shown, read.changes.length, read.reading], [registered, 1, '']);
    assert.equal(advance(read, registered, true), read);
    assert.equal(compare(read, registered, true), read);
  }
  const back = advance({ ...waiting, shown: registered }, direct, true);
  assert.deepEqual([back.shown, back.changes.length, back.reading], [direct, 2, '']);
  assert.equal(compare(back, direct, true), back);
  // 今は使わない規約の欄や、終わった確認の案内を、変更点と重ねて残さない。
  assert.equal(checkNote({ loading: false, changes: back.changes, reload: () => {} }), '');
  const refused =
    'このプロジェクトの規約は、登録した Git の sacty.project.yaml で決まります。プロジェクトの内容を確認し直し、規約の指定を外してから依頼してください';
  assert.equal(isOutdated(new ApiError(409, refused)), true);
});

test('離れている間に登録の方法が替わっても示し、登録できたか分からない依頼は前の内容で照会する', () => {
  const store = new UnfinishedStore();
  const from: Seed = { refs: [], project: 'stock', mode: '' };
  for (const [before, now] of [
    [direct, registered],
    [registered, direct],
  ]) {
    const entry = store.fresh(from);
    store.keep({ ...entry, project: 'stock', draft: draft(), shown: before });
    const resumed = advance({ ...start, shown: store.open(from).shown ?? null }, now, true);
    assert.ok(compare(resumed, now, true).changes.length);
    store.discard(entry.id);
  }
  const entry = store.fresh(from);
  const first = store.begin(entry.id, send(catalogOf()));
  store.fail(entry.id, false);
  const value = draft();
  const next = toInput(moved, value, settle(moved, value, undefined, shop({ preview: 'r1' })));
  const again = store.begin(entry.id, next);
  assert.deepEqual([again.key, again.input], [first.key, first.input]);
});

test('AI を呼び出さない依頼で別の変更を確かめても、送信先の変更は開発に替えた後に 1 度示す', () => {
  const told = 'AI の送信先が Claude Code（Anthropic、API キー）に変わりました';
  const before: Confirmation = { ...start, shown: shown(catalogOf({}, [codex])) };
  const now = shown(catalogOf({ preview: 'p2', source: 'github' }, [claude]));
  const inspecting = compare(before, now, false);
  assert.equal(inspecting.changes.length, 1);
  assert.ok(!inspecting.changes.includes(told));
  // 点検のままなら、もう一度は止めない。
  assert.equal(compare(inspecting, now, false), inspecting);
  const developing = compare(inspecting, now, true);
  assert.deepEqual(developing.changes, [told]);
  assert.equal(compare(developing, now, true), developing);

  // 前の版のサーバーは送信先を返さないので、返し始めただけでは替わったと言わない。
  const unknown = compare({ ...start, shown: shown(catalogOf()) }, now, false);
  assert.equal(compare(unknown, now, true), unknown);

  // 登録の方法が替わったときは、種類によらず一緒に示すので、開発に替えても繰り返さない。
  const changed = registeredAs('stock', [claude]);
  const replaced = compare(before, changed, false);
  assert.deepEqual([replaced.changes.length, replaced.changes[1]], [2, told]);
  assert.equal(compare(replaced, changed, true), replaced);
});

test('登録できたか分からない依頼は、設定が替わっても、前の確認値のまま同じ key で照会する', () => {
  const store = new UnfinishedStore();
  const entry = store.fresh({ refs: [], project: 'stock', mode: '' });
  const first = store.begin(entry.id, send(catalogOf()));
  store.fail(entry.id, false);
  const again = store.begin(entry.id, send(catalogOf({ preview: 'p2' })));
  assert.deepEqual([again.key, again.input.preview], [first.key, 'p1']);
});

test('直接書いたプロジェクトの変更点には Git の版を書かず、読み直しの間と失敗を区別する', () => {
  const update = renderToStaticMarkup(
    createElement(ProjectUpdate, { look: { changes: ['今の取得範囲は src です'] }, lost: null }),
  );
  assert.match(
    update,
    /role="alert".*更新されました.*今の取得範囲は src.*入力は残しています.*もう一度「依頼する」/,
  );
  assert.doesNotMatch(update, /今の版は|使う規約を確認/);

  const reread = (loading: boolean, failed: boolean) =>
    renderToStaticMarkup(createElement(ProjectReread, { look: { loading, failed, reload: () => {} } }));
  assert.match(reread(true, false), /role="status".*終わるまで依頼できません.*残っています/);
  assert.match(reread(false, true), /role="alert".*確認できませんでした.*残っています.*もう一度確認する/);
  assert.equal(reread(false, false), '');
});

test('サービス側のコピーを読む対象では、対象の URL を取得元にせず、PR の作成先と分けて示す', () => {
  const catalog = catalogOf();
  const pr_first = { api: 'example/shop-api' };
  const notes = (preview: ProjectPreview) => {
    const value = draft({ project: 'shop', mode: 'plan' });
    const plan = settle(catalog, value, undefined, preview);
    return [outcomeOf(catalog, value, plan)?.reading ?? '', draftNote(catalog, plan)];
  };
  const [reading, drafting] = notes(shop({ local: ['api'], pr_first }));
  assert.match(reading, /サービス側のローカル Git にある作業対象 api のソース（src）/);
  assert.doesNotMatch(reading, /github/i);
  assert.match(drafting, /example\/shop-api にドラフト PR/);
  assert.equal(
    targetPlace(shop({ local: ['api'] }), 'api'),
    `サービス側のローカル Git · 既定のブランチ · 取得範囲 src（対象の URL ${repository} から直接は取得しません）`,
  );

  // 伝えない前の版と、ほかの対象だけがコピーを使うときは、今までどおり示す。
  for (const preview of [shop({ pr_first }), shop({ pr_first, local: ['web'] })]) {
    assert.doesNotMatch(notes(preview)[0], /ローカル/);
    assert.equal(targetPlace(preview, 'api'), `${repository} · 既定のブランチ · 取得範囲 src`);
  }
});

test('Git で登録したプロジェクトも、読む場所と PR の作成先だけが変わったことを示す', () => {
  const local = shop({ preview: 'p2', local: ['api'] });
  assert.deepEqual(changesBetween(shop(), local), [
    '作業対象 api のコードを読む場所が、サービス側のローカル Git に変わりました',
  ]);
  assert.deepEqual(changesBetween(local, shop()), [
    `作業対象 api のコードを読む場所が、対象の URL ${repository} に変わりました`,
  ]);
  const drafting = shop({ preview: 'p2', pr_first: { api: 'example/shop-api' } });
  assert.match(changesBetween(shop(), drafting).join(), /example\/shop-api のドラフト PR にするように/);
  assert.match(changesBetween(drafting, shop()).join(), /自動では作らなくなりました/);
  // 読むだけの対象では PR を作らない。
  const read_only = { api: { code: 'forbidden', message: '作業環境がありません' } } as const;
  assert.deepEqual(changesBetween(shop({ read_only }), { ...drafting, preview: 'p1', read_only }), []);
});
