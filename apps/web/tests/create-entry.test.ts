import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask, type NewTaskProps } from '@/features/create';
import { blank, type Draft, modeNote, settle, targetField, toInput } from '@/features/create/draft';
import { checkMode, kindNote, kindsOf, lostMode, othersNote } from '@/features/create/kinds';
import { outcomeOf } from '@/features/create/outcome';
import { StartSummary } from '@/features/create/start-summary';
import {
  leftover,
  nameOf,
  type Seed,
  type Unfinished,
  unfinishedFor,
  UnfinishedStore,
  written,
} from '@/features/create/unfinished';
import type { Api } from '@/lib/api';
import type { Catalog, CatalogProject, ProjectPreview } from '@/lib/types';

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
    memo: project({ source: 'notes' }),
    remote: project({ source: 'github', github: 'example/remote', source_paths: ['src'], pr_first: true }),
    stock: project(),
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
const direct: Catalog = { ...catalog, orchestrator: '' };

const limited = { code: 'forbidden', message: '使える作業環境がありません' } as const;
const shop = (names: string[], change: Partial<ProjectPreview> = {}): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: Object.fromEntries(
      names.map((name) => [name, { repository: `https://git.example.com/shop/${name}.git` }]),
    ),
  },
  ...change,
});

const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const planOf = (change: Partial<Draft>, preview?: ProjectPreview, settings = catalog) =>
  settle(settings, draft(change), undefined, preview);
const outcome = (change: Partial<Draft>, preview?: ProjectPreview, settings = catalog) =>
  outcomeOf(settings, draft(change), planOf(change, preview, settings));

const seed = (change: Partial<Seed> = {}): Seed => ({ refs: [], project: '', mode: '', ...change });
/** 画面で書いた後と同じように残す。 */
const write = (store: UnfinishedStore, from: Seed, change: Partial<Draft>, name = 'stock'): Unfinished => {
  const entry = store.open(from);
  const next = { ...entry, project: name, draft: { ...entry.draft, ...change } };
  store.keep(next);
  return next;
};

test('書きかけは、同じプロジェクト、参照した版、明示した開発の依頼にだけ戻す', () => {
  const store = new UnfinishedStore();
  const plain = write(store, seed({ project: 'stock' }), { request: '在庫を直す' });
  const older = write(store, seed({ refs: ['a@1'] }), { request: '前の版から' });
  const newer = write(store, seed({ refs: ['a@2'] }), { request: '次の版から' });

  assert.equal(store.open(seed({ project: 'stock' })).id, plain.id);
  assert.equal(store.open(seed({ refs: ['a@1'] })).draft.request, '前の版から');
  assert.equal(store.open(seed({ refs: ['a@2'] })).id, newer.id);
  // 別のプロジェクトと、開発の明示では、前の入力を混ぜない。
  assert.equal(store.open(seed({ project: 'memo' })).draft.request, '');
  const developing = store.open(seed({ refs: ['a@2'], mode: 'plan' }));
  assert.deepEqual([developing.draft.request, developing.draft.mode], ['', 'plan']);
  assert.deepEqual(developing.draft.refs, ['a@2']);
  // 全プロジェクトの画面からは、成果を引き継がない最後の書きかけを続ける。
  assert.equal(store.open(seed()).id, plain.id);
  assert.deepEqual(
    store.others(plain.id).map(({ id }) => id),
    [newer.id, older.id],
  );
});

test('画面の中でプロジェクトを替えた書きかけを、元のプロジェクトの依頼として開かない', () => {
  const store = new UnfinishedStore();
  const moved = write(store, seed({ project: 'stock' }), { project: 'memo', request: '整理' }, 'memo');
  assert.notEqual(store.open(seed({ project: 'stock' })).id, moved.id);
  assert.equal(store.open(seed({ project: 'memo' })).id, moved.id);
});

test('引き継ぐ版を外した書きかけを、その版からの依頼として開かない', () => {
  const store = new UnfinishedStore();
  const entry = write(store, seed({ refs: ['a@1'] }), { request: '続き', refs: ['b@1'] });
  assert.notEqual(store.open(seed({ refs: ['a@1'] })).id, entry.id);
  assert.equal(store.others(0)[0].id, entry.id);
});

test('何も書いていない依頼は残さず、破棄した書きかけは戻さない', () => {
  const store = new UnfinishedStore();
  const empty = write(store, seed({ refs: ['a@1'] }), { mode: 'research', request: ' \n' });
  assert.equal(written(empty), false);
  assert.equal(store.has(empty.id), false);
  // 参照を選び直しただけでも、選んだ手間は残す。
  assert.equal(written({ origin: [], draft: draft({ refs: ['b@1'] }) }), true);

  const entry = write(store, seed(), { request: '在庫を直す' });
  store.keep({ ...entry, draft: { ...entry.draft, request: '' } });
  assert.equal(store.has(entry.id), false);
  const other = write(store, seed(), { request: '別の依頼' });
  store.discard(other.id);
  assert.deepEqual(store.others(0), []);
});

/** 画面から送るときと同じ内容。 */
const inputOf = ({ draft: value }: Unfinished) => toInput(catalog, value, settle(catalog, value));

test('送っている間は同じ入力を開かず、送信中と分かるようにし、終わったら知らせる', () => {
  const store = new UnfinishedStore();
  let told = 0;
  const stop = store.subscribe(() => {
    told += 1;
  });
  const entry = write(store, seed(), { project: 'stock', request: '在庫を直す' });
  assert.equal(told, 0);
  const { key } = store.begin(entry.id, inputOf(entry));
  assert.notEqual(store.open(seed()).id, entry.id);
  assert.deepEqual(store.others(0), []);
  assert.deepEqual(
    store.sending(0).map((sent) => sent.key),
    [key],
  );
  assert.deepEqual(store.sending(entry.id), []);

  store.complete(entry.id);
  assert.deepEqual([store.sending(0), store.others(0), told], [[], [], 2]);
  // 残っていた描画が控え直しても、登録できた依頼をもう一度送れる形に戻さない。
  store.keep(entry);
  assert.equal(store.has(entry.id), false);
  stop();
  store.discard(0);
  assert.equal(told, 2);
});

test('登録できたか分からない依頼は、内容が変わっても、断られても、同じ key と同じ内容で送り直す', () => {
  const store = new UnfinishedStore();
  const entry = write(store, seed(), { project: 'stock', request: '在庫を直す' });
  const first = store.begin(entry.id, inputOf(entry));
  store.fail(entry.id, false);
  assert.equal(store.open(seed()).id, entry.id);
  assert.equal(store.sent(entry.id)?.unconfirmed, true);

  const edited = { ...entry, draft: { ...entry.draft, request: '別の内容' } };
  store.keep(edited);
  // 409 は、先の送信が登録されていたときにも届く。
  for (const refused of [true, false, true]) {
    const again = store.begin(entry.id, inputOf(edited));
    assert.deepEqual([again.key, again.input], [first.key, first.input]);
    store.fail(entry.id, refused);
    assert.equal(store.sent(entry.id)?.unconfirmed, true);
  }

  // 人が別の依頼にすると明示したときだけ、今の入力を新しい key で送る。
  store.separate(entry.id);
  assert.equal(store.sent(entry.id), undefined);
  const next = store.begin(entry.id, inputOf(edited));
  assert.notEqual(next.key, first.key);
  assert.equal(next.input.request, '別の内容');
});

test('最初の送信が断られたら、直した内容を新しい依頼として送れる', () => {
  const store = new UnfinishedStore();
  const entry = write(store, seed(), { project: 'stock', request: '在庫を直す' });
  const { key } = store.begin(entry.id, inputOf(entry));
  store.fail(entry.id, true);
  assert.equal(store.sent(entry.id), undefined);
  assert.equal(store.open(seed()).id, entry.id);
  assert.notEqual(store.begin(entry.id, inputOf(entry)).key, key);
});

test('本文のない依頼も、登録できたか分からない間は残す', () => {
  const store = new UnfinishedStore();
  const from = seed({ project: 'stock' });
  const checking = write(store, from, { mode: 'inspect' });
  const { key } = store.begin(checking.id, inputOf(checking));
  store.keep(checking);
  store.fail(checking.id, false);
  const { id } = store.open(from);
  assert.deepEqual([id, store.sent(id)?.key], [checking.id, key]);
});

test('Issue や作業環境の確認では送らない本文を、登録した後も別の書きかけとして残す', () => {
  const text = { project: 'remote', request: '在庫を直す', criteria: '条件' };
  const issue = { ...text, source: 'issue', issue: '42' } as const;
  for (const [change, input] of [
    [issue, { project: 'remote', issue: 42 }],
    [
      { ...text, mode: 'prepare' },
      { project: 'remote', mode: 'prepare', title: '確認' },
    ],
  ] as const) {
    const store = new UnfinishedStore();
    const entry = write(store, seed(), change, 'remote');
    store.begin(entry.id, input);
    store.complete(entry.id);
    const [rest, ...others] = store.others(0);
    assert.deepEqual(others, []);
    assert.notEqual(rest.id, entry.id);
    const { criteria, issue: number, mode, request, source } = rest.draft;
    assert.deepEqual([request, criteria, number, mode, source], ['在庫を直す', '条件', '', '', 'manual']);
  }
  // 送った内容だけなら何も残さず、文章の依頼では知らせない。
  assert.equal(leftover(draft({ source: 'issue', issue: '42' }), { issue: true, preparing: false }), null);
  assert.equal(leftover(draft({ request: '本文' }), { issue: false, preparing: false }), null);
  const waiting = leftover(draft({ source: 'issue', issue: '42' }), { issue: false, preparing: true });
  assert.equal(waiting?.issue, '42');
});

test('書きかけは接続ごとに分け、別の接続に引き継がない', () => {
  const connect = (): Api => {
    const unused = () => Promise.reject(new Error('通信しない'));
    return { get: unused, post: unused, text: unused };
  };
  const [first, second] = [connect(), connect()];
  write(unfinishedFor(first), seed(), { request: '在庫を直す' });
  assert.equal(unfinishedFor(first).open(seed()).draft.request, '在庫を直す');
  assert.equal(unfinishedFor(second).open(seed()).draft.request, '');
});

test('書きかけの名前は、Issue、題名、種類の順に、分かるもので付ける', () => {
  assert.equal(nameOf(draft({ source: 'issue', issue: ' 42 ', request: '本文' })), 'Issue 42');
  assert.equal(nameOf(draft({ request: '在庫を直す。詳しく' })), '在庫を直す。詳しく');
  assert.equal(nameOf(draft({ mode: 'prepare' })), '作業環境を事前に確認');
  assert.equal(nameOf(draft()), '本文は未入力');
});

test('種類は自動と提案を先に並べ、残りも減らさず、選べないものは出さない', () => {
  const stock = kindsOf(planOf({}));
  assert.deepEqual(stock.main, ['ask', 'plan']);
  assert.deepEqual([...stock.main, ...stock.others].sort(), [...planOf({}).modes].sort());
  assert.match(othersNote(stock), /直接実装/);
  const notes = kindsOf(planOf({ project: 'memo' }));
  assert.deepEqual(notes.main, ['ask']);
  assert.doesNotMatch(othersNote(notes), /実装|作業環境/);
  // 統括なしでは候補が少ないので、もう一段の選択を挟まない。
  assert.deepEqual(kindsOf(planOf({}, undefined, direct)), { main: ['auto', 'plan', 'quick'], others: [] });
});

test('登録したプロジェクトの自動選択は、選んでいない間も、開発の確認に同じ依頼を使えると示す', () => {
  const plan = planOf({ project: 'shop', mode: 'plan' }, shop(['api']));
  assert.match(kindNote(plan, 'ask'), /開発は同じ依頼で作業条件を確認/);
  assert.equal(kindNote(plan, 'plan'), modeNote(plan));
  assert.match(kindNote(planOf({ mode: 'plan' }), 'ask'), /開発は提案への承認後に始まります/);
});

test('明示した開発を選べなければ、相談に替えて送らずに止める', () => {
  const developing = { project: 'shop', mode: 'plan', request: '進める' };
  for (const preview of [shop([]), shop(['api'], { read_only: { api: limited } })]) {
    const plan = planOf(developing, preview);
    assert.equal(lostMode(developing, plan), '開発 · 提案を先に承認');
    assert.equal(checkMode(developing, plan)?.field, 'mode');
  }
  assert.equal(checkMode(developing, planOf(developing, shop(['api']))), null);
  // 確認が済むまでと、プロジェクトが決まるまでは、使えないと決めない。
  assert.equal(checkMode(developing, planOf(developing)), null);
  assert.equal(checkMode(developing, planOf({ ...developing, project: 'removed' })), null);
  assert.equal(checkMode({ mode: '' }, planOf({ project: 'memo' })), null);
  assert.equal(checkMode({ mode: 'quick' }, planOf({ project: 'memo', mode: 'quick' }))?.field, 'mode');
});

test('読むだけの対象は選ぶ前に見分けられ、選んだ後に開発を勧めない', () => {
  const preview = shop(['api', 'web'], { read_only: { web: limited } });
  const asking = draft({ project: 'shop', target: 'web' });
  const plan = settle(catalog, asking, undefined, preview);
  assert.deepEqual(targetField(asking, plan)?.options.slice(1), [
    ['api', 'api'],
    ['web', 'web（今は読むだけ）'],
  ]);
  assert.match(modeNote(plan), /web は今は読むだけで、コードを変える依頼には使えません/);
  assert.doesNotMatch(modeNote(plan), /選んでください/);
});

test('依頼する前に、登録形態ごとの読む範囲を示す', () => {
  const reading = (...args: Parameters<typeof outcome>) => outcome(...args)?.reading ?? '';
  assert.match(reading({ project: 'memo' }), /だけを使います。コードは取得しません/);
  assert.match(reading({}), /サービス側のローカル Git のソース（リポジトリ全体）/);
  assert.match(reading({ project: 'remote' }), /GitHub の example\/remote のソース（src）/);
  assert.match(reading({ project: 'remote', source: 'issue' }), /^Issue の内容/);
  assert.match(reading({ refs: ['a@1', 'a@2'] }), /参照する成果 2 件/);

  assert.match(reading({ project: 'shop' }, shop(['api'])), /コードは取得しません/);
  assert.match(reading({ project: 'shop', target: 'api' }, shop(['api'])), /作業対象 api のソース/);
  assert.match(reading({ project: 'shop', mode: 'plan' }, shop(['api', 'web'])), /対象はまだ未定/);
  // プロジェクトか、登録した Git の内容が決まるまでは、推測で示さない。
  assert.equal(outcome({ project: 'removed' }), null);
  assert.equal(outcome({ project: 'shop' }), null);
});

test('書き込みと届くものは、実際に起こり得ることだけを示す', () => {
  for (const change of [{ mode: 'research' }, { project: 'memo' }]) {
    assert.match(outcome(change)?.writing ?? '', /^ありません/);
  }
  assert.match(outcome({ project: 'shop' }, shop(['api']))?.writing ?? '', /^ありません/);
  assert.match(outcome({ mode: 'plan' })?.writing ?? '', /自動では書き込みません/);
  assert.match(outcome({})?.receiving ?? '', /開発の提案/);
  assert.doesNotMatch(outcome({ project: 'memo' })?.receiving ?? '', /開発/);
  assert.doesNotMatch(outcome({ project: 'shop' }, shop([]))?.receiving ?? '', /開発/);
  assert.match(outcome({ mode: 'plan' })?.receiving ?? '', /承認するまで実装は始まりません/);
  assert.match(outcome({ mode: 'quick' })?.receiving ?? '', /提案は挟みません/);

  // 送信先が分からないことと、つないだ AI がないことを取り違えない。
  assert.equal(outcome({ mode: 'inspect' })?.unsent, 'AI は呼び出しません。');
  assert.match(outcome({})?.unsent ?? '', /確認できません/);
  const alone = { ...catalog, recipients: [] };
  assert.match(outcome({}, undefined, alone)?.unsent ?? '', /接続済みの AI がない/);
});

test('受け付けない依頼があるプロジェクトでは、始まると言い切らず、送信先と作成先の注意も残す', () => {
  const summary = (limited: boolean) =>
    renderToStaticMarkup(
      createElement(StartSummary, {
        id: 'outcome',
        outcome: outcome({ project: 'shop', mode: 'plan' }, shop(['api'])),
        waiting: '',
        limited: limited ? { id: 'limited', onShow: () => {} } : null,
        simulated: null,
        recipients: createElement('p', null, '送信先の注意'),
        drafting: createElement('p', null, '作成先の注意'),
      }),
    );
  const held = summary(true);
  assert.match(held, /<h2[^>]*>受け付けられた場合<\/h2>.*<p id="limited".*受け付けない依頼を見る<\/button>/);
  assert.match(held, /<\/button>.*送信先の注意.*作成先の注意.*最初に届くもの/);
  assert.doesNotMatch(held, /依頼すると/);
  const open = summary(false);
  assert.match(open, /<h2[^>]*>依頼すると<\/h2>.*送信先の注意.*作成先の注意/);
  assert.doesNotMatch(open, /受け付け|<button/);
});

const screen = (
  change: Partial<NewTaskProps> = {},
  entries: [Seed, Partial<Draft>][] = [],
  prepare: (store: UnfinishedStore) => void = () => {},
): string => {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const api: Api = { get: unused, post: unused, text: unused };
  for (const [from, input] of entries) write(unfinishedFor(api), from, input);
  prepare(unfinishedFor(api));
  return renderToStaticMarkup(
    createElement(NewTask, {
      api,
      catalog,
      initialRefs: [],
      onCreated: () => {},
      notify: () => {},
      refresh: unused,
      ...change,
    }),
  );
};
const checked = (html: string): string | undefined =>
  /<input(?=[^>]* checked="")[^>]* value="([^"]+)"/.exec(html)?.[1];

test('選んでいたプロジェクトと明示した開発を初期値にし、設定にない名前は別のものに替えない', () => {
  const stock = screen({ initialProject: 'stock' });
  assert.match(stock, /<option value="stock" selected="">/);
  assert.equal(checked(stock), 'ask');
  assert.match(stock, /依頼すると.*読めるもの.*AI への送信.*書き込み.*最初に届くもの/);
  assert.equal(checked(screen({ initialProject: 'stock', initialMode: 'plan' })), 'plan');
  assert.match(screen({ initialProject: 'removed' }), /<option value="" selected="">選んでください/);
  // 開発を選べないプロジェクトでは、相談を選んだようには見せない。
  const notes = screen({ initialProject: 'memo', initialMode: 'plan' });
  assert.equal(checked(notes), undefined);
  assert.match(notes, /提案を先に承認」は、このプロジェクトでは今は使えません/);
});

test('開き直すと続きを示し、別の依頼の書きかけは閉じた一覧に分ける', () => {
  const entries: [Seed, Partial<Draft>][] = [
    [seed({ refs: ['a@1'] }), { request: '調査の続き' }],
    [seed({ project: 'stock' }), { request: '在庫を直す' }],
  ];
  const html = screen({ initialProject: 'stock' }, entries);
  assert.match(html, /前に書いた内容の続きです.*白紙から書く/);
  assert.match(html, /<textarea[^>]*name="request"[^>]*>在庫を直す<\/textarea>/);
  assert.match(html, /<details(?![^>]* open="").*ほかの書きかけ.*1 件.*調査の続き/);
  const other = screen({ initialProject: 'remote' }, entries);
  assert.doesNotMatch(other, /前に書いた内容の続き|<textarea[^>]*name="request"[^>]*>[^<]/);
  assert.match(other, /ほかの書きかけ.*2 件/);
  assert.doesNotMatch(screen(), /ほかの書きかけ|前に書いた内容の続き/);
});

test('送信中と、登録できたか分からない依頼を、開き直した画面と別の依頼の画面で示す', () => {
  const stock = seed({ project: 'stock' });
  const entries: [Seed, Partial<Draft>][] = [[stock, { request: '在庫を直す' }]];
  const send = (finish: boolean) => (store: UnfinishedStore) => {
    const entry = store.open(stock);
    store.begin(entry.id, inputOf(entry));
    if (finish) store.fail(entry.id, false);
  };
  const sending = screen({ initialProject: 'stock' }, entries, send(false));
  assert.match(sending, /role="status"[^>]*>「在庫を直す」を登録しています/);
  assert.match(sending, /<textarea[^>]*name="request"[^>]*><\/textarea>/);

  const unsure = screen({ initialProject: 'stock' }, entries, send(true));
  assert.match(unsure, /登録できたか確認できていません.*<fieldset disabled="".*在庫を直す<\/textarea>/);
  assert.match(unsure, /同じ内容で送り直す<\/button>.*別の依頼として書き直す<\/button>/);
  const other = screen({ initialProject: 'remote' }, entries, send(true));
  assert.match(other, /ほかの書きかけ.*1 件（登録できたか未確認 1 件）.*在庫を直す/);
  assert.doesNotMatch(other, /同じ内容で送り直す/);
});

test('Issue に切り替えても本文を送らないことと、残すことを示す', () => {
  const remote = seed({ project: 'remote' });
  const html = screen({ initialProject: 'remote' }, [], (store) => {
    write(store, remote, { source: 'issue', issue: '42', request: '在庫を直す' }, 'remote');
  });
  assert.match(html, /<input(?=[^>]* name="issue")[^>]* value="42"/);
  assert.match(html, /今回は送りません。登録した後も「新しい依頼」に残します/);
  assert.doesNotMatch(html, /name="request"/);
});

test('統括がなく成果を引き継げないときは、参照を黙って落とさずに知らせる', () => {
  const html = screen({ catalog: direct, initialRefs: ['a@1'], initialProject: 'stock' });
  assert.match(html, /成果を引き継いだ依頼を作れません/);
  assert.match(html, /<h1[^>]*>新しい依頼<\/h1>/);
  assert.equal(checked(html), 'auto');
});
