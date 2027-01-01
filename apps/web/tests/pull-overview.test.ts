import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Overview } from '@/features/detail/overview';
import { NavigationProvider } from '@/features/detail/parts';
import { pullNumber } from '@/features/detail/pull-lead';
import type { Catalog, Detail, HistoryEvent, Judgment, PullFeed, PullReview, Task } from '@/lib/types';

const head = 'feedc0de'.repeat(5);
const previous = 'beadfeed'.repeat(5);
const pull = 'https://github.com/example/shop/pull/7';
const note = '登録した node の版が合いません';

const feed = (overrides: Partial<PullFeed> = {}): PullFeed => ({
  head,
  status: 'open',
  draft: true,
  ci: 'success',
  comments: [],
  partial: false,
  ...overrides,
});

const review = (overrides: Partial<PullReview> = {}): PullReview => ({
  head,
  round: 1,
  phase: 'clear',
  summary: 'どの観点からも指摘はありません',
  seen: [],
  comments: [],
  ci: 'success',
  ...overrides,
});

const judgment: Judgment = {
  verdict: 'pass',
  action: '承認できます',
  responses: [{ ref: 'earlier-1', use: 'keep', reason: '下限で止まる' }],
};
const adopted = { file: 'decision-1', line: 1, fact: '負の数が出る', impact: '0 と出る', uncertainty: '' };
const earlier = {
  lens: 'earlier' as const,
  digest: 'digest-2',
  summary: '以前の問題を確かめました',
  signals: { 'earlier-1': adopted },
};

/** 人の指摘で直し、同じ PR に発行した版。レビューと CI が揃い、人が GitHub で判断する。 */
const task = (overrides: Partial<Task> = {}): Task => ({
  id: '0123456789abcdef',
  revision: 9,
  state: 'published',
  stage: 'decide',
  input: {
    project: 'sample',
    title: '残数の表示を直す',
    request: '',
    mode: 'quick',
    context: 'shared',
    backend: 'local',
    lenses: [],
  },
  created: 0,
  updated: 0,
  base: 'a'.repeat(40),
  branch: 'main',
  demo: false,
  excluded: 0,
  agent_names: { implement: 'writer', observe: 'observer', decide: 'judge' },
  context_digest: 'c'.repeat(64),
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 1,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  pr_first: true,
  github: 'example/shop',
  published_url: pull,
  pr_head: head,
  pr_previous: previous,
  pr_status: 'open',
  pr_feed: feed(),
  pr_review: review(),
  candidate: {
    id: 'v2',
    digest: 'digest-2',
    paths: ['src/stock.mjs'],
    added: 2,
    deleted: 1,
    summary: '残数の下限を設けました',
  },
  decisions: [
    { id: 'two', candidate_id: 'v2', digest: 'digest-2', inputs: '', reports: { earlier }, judgment },
  ],
  check_notes: [note],
  behavior: [{ id: 'run-1', candidate_id: 'v2', digest: 'digest-2', scope: '', status: 'same' }],
  ...overrides,
});

const event = (revision: number, kind: string, detail: string): HistoryEvent => ({
  revision,
  at: 0,
  kind,
  detail,
});

const view = (overrides: Partial<Task> = {}, rest: Partial<Omit<Detail, 'task'>> = {}): Detail => ({
  task: task(overrides),
  history: [],
  actions: ['reconcile', 'revise'],
  decision: { verdict: 'pass' },
  standing: { group: 'attention', code: 'pull_ready' },
  judgment,
  criteria: ['残数は 0 未満にしない'],
  exchange: {
    asked: event(5, 'revise', '在庫が足りないと負の数になります'),
    latest: event(7, 'candidate', '残数の下限を設けました'),
  },
  comparisons: [
    {
      check: 1,
      rows: [
        { input: '在庫 0 で注文', before: '-1', after: '0' },
        { input: '在庫 3 で注文', before: '2', after: '2' },
      ],
    },
  ],
  current_behavior_id: 'run-1',
  ...rest,
});

const catalog: Catalog = {
  projects: {},
  backends: {},
  context: 'shared',
  backend: 'local',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'judge',
  manage: false,
  git_profiles: [],
};

function render(detail: Detail): string {
  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const shown = createElement(Overview, { view: detail, catalog, onNew: nothing });
  return renderToStaticMarkup(createElement(NavigationProvider, { value: navigation }, shown));
}

/** 並びが違うか、欠けていれば、その部分の文字を示して失敗する。 */
function assertOrder(html: string, parts: readonly string[]): void {
  let from = 0;
  for (const part of parts) {
    const at = html.indexOf(part, from);
    assert.ok(at >= 0, part);
    from = at + part.length;
  }
}

const count = (html: string, part: string): number => html.split(part).length - 1;

const STATUS = '>PR の確認状況<';
const REPLIES = '>Sacty への指摘と返答<';

/** 指摘と返答より前に読む部分。 */
const opening = (html: string): string => html.split(REPLIES)[0];

/** 指摘と返答を、PR の確認状況より先に示しているか。どちらかがなければ失敗する。 */
function leads(html: string, name?: string): boolean {
  const [replies, status] = [html.indexOf(REPLIES), html.indexOf(STATUS)];
  assert.ok(replies >= 0 && status >= 0, name);
  return replies < status;
}

test('人の依頼で直した PR では、次の行動のすぐ後に指摘と返答を示し、CI とレビュー、根拠、詳細を続ける', () => {
  const html = render(view());
  assertOrder(html, [
    'PR #7',
    '発行した版',
    'feedc0de',
    'GitHub の PR で差分を確認してください',
    'PR をマージすると完了です。Approve だけでは完了になりません。',
    REPLIES,
    '在庫が足りないと負の数になります',
    '残数の下限を設けました',
    '履歴でこれまでのやり取りを見る',
    '今の版の変更',
    '差分を見る',
    '続け方と対象の版',
    '自動ではマージしません。',
    STATUS,
    'GitHub の CI',
    '成功',
    'PR のレビュー',
    '要対応の指摘なし',
    '指摘と動作の確認',
    '解消と判断',
    '結果が変わった例',
    '在庫 0 で注文',
    '変更前と同じ結果の例',
    '在庫 3 で注文',
    '未確認の点と注意',
    note,
    'レビューと投稿の詳細',
    '次にできること',
    'レビューの内訳',
    '残数は 0 未満にしない',
    '検証とAI の総合判断',
  ]);
  // PR を開くリンクは操作の欄に任せ、ここには置かない。
  assert.ok(!html.includes(`href="${pull}"`));
  // 返答の前に、結果の説明や、開いて読む欄を挟まない。
  assert.doesNotMatch(opening(html), /CI は成功しています|<details/);
  for (const once of ['続け方と対象の版', '履歴でこれまでのやり取りを見る']) assert.equal(count(html, once), 1);
});

test('指摘した人は指摘の文に添えて残し、直している途中の返答を、最新の報告と分ける', () => {
  const { exchange } = view();
  assert.ok(exchange);
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const asked = { ...exchange.asked, by };
  const html = render(view({}, { exchange: { ...exchange, asked } }));
  assert.ok(html.includes('r5　指摘した人 山田（01234567）　在庫が足りないと負の数になります'));
  assert.ok(!html.includes('>指摘した人<'));

  const first = event(6, 'candidate', '負の数を隠しました');
  const repaired = render(
    view({}, { exchange: { asked, first, latest: event(8, 'candidate', '下限を 0 に') } }),
  );
  assert.ok(leads(repaired));
  assertOrder(repaired, ['最初の返答', '途中版での返答', '負の数を隠しました', '最新の報告', '下限を 0 に']);
});

test('初めての PR では、PR に出す前に修正を頼んでいても、案内の全文と確認状況を先に示す', () => {
  const html = render(view({ pr_previous: undefined }));
  assert.ok(!leads(html));
  assertOrder(html, [
    'レビューに要対応の指摘はなく、CI は成功しています。',
    '自動ではマージしません。',
    '続け方と対象の版',
    STATUS,
    REPLIES,
  ]);
  const plain = render(view({ pr_previous: undefined }, { exchange: undefined }));
  assertOrder(plain, ['続け方と対象の版', STATUS, '変更の概要', '指摘と動作の確認']);
});

type Rest = Partial<Omit<Detail, 'task'>>;
const waits = (code: NonNullable<Detail['standing']>['code']): Pick<Detail, 'standing'> => ({
  standing: { group: 'attention', code },
});

test('待つ理由が案内だけで分かる間は、理由を先に示したまま、返答を確認状況より前に置く', () => {
  const cases: [name: string, overrides: Partial<Task>, rest: Rest, title: string][] = [
    ['CI の実行中', { pr_feed: feed({ ci: 'pending' }) }, waits('ci_pending'), 'CI の結果を待っています'],
    ['CI の報告なし', { pr_feed: feed({ ci: 'none' }) }, waits('ci_none'), 'CI の報告はありません'],
    ['CI が不明', { pr_feed: feed({ ci: 'unknown' }) }, waits('ci_unknown'), 'CI の結果を確認できていません'],
    ['CI の失敗', { pr_feed: feed({ ci: 'failure' }) }, waits('ci_failed'), 'PR の CI が失敗しています'],
    [
      'レビュー中',
      { state: 'running', stage: 'observe', pr_review: review({ phase: 'observing', summary: '' }) },
      { standing: { group: 'active', code: 'pull_reviewing' }, actions: ['pause'] },
      '発行した版をレビューしています',
    ],
  ];
  for (const [name, overrides, rest, title] of cases) {
    const html = render(view(overrides, rest));
    assert.ok(leads(html, name), name);
    assertOrder(html, [title, REPLIES, '残数の下限を設けました', STATUS]);
    assert.doesNotMatch(html, /マージすると完了/, name);
  }
});

test('未反映、保留、未確認、版の違い、停止、返答の受領前では、指摘と返答を確認状況より先に出さない', () => {
  const { exchange } = view();
  assert.ok(exchange);
  const failed = { pr_feed: feed({ ci: 'failure' }) };
  const late = { received: [], pending: [{ id: 'late', reason: 'late' as const }], excluded: [] };
  const cases: [name: string, overrides: Partial<Task>, rest?: Rest][] = [
    ['返答の受領前', {}, { exchange: { asked: exchange.asked } }],
    ['修正候補が未反映', { pr_review: review({ phase: 'fix' }) }, waits('pull_fix')],
    ['レビューの保留', { pr_review: review({ phase: 'attention' }) }, waits('pull_attention')],
    ['レビュー未完了', { pr_review: review({ phase: 'incomplete' }) }, waits('review_incomplete')],
    ['判定していない投稿', {}, { pull_posts: late }],
    ['CI の失敗とレビューの保留', { ...failed, pr_review: review({ phase: 'attention' }) }, waits('ci_failed')],
    ['CI の失敗と投稿', failed, { ...waits('ci_failed'), pull_posts: late }],
    ['CI の失敗と取り込みの欠け', { pr_feed: feed({ ci: 'failure', partial: true }) }, waits('ci_failed')],
    ['自動確認の失敗', { pr_watch_failed: true }],
    ['下書きの解除', { pr_feed: feed({ draft: false }) }, waits('pull_undrafted')],
    ['参照元の警告', {}, { source_warning: '参照元を確認できません' }],
    ['状況が不明', {}, { standing: undefined }],
    ['レビューの停止', { state: 'paused', stage: 'observe', pr_review: review({ phase: 'observing' }) }],
    ['版の違い', { pr_status: 'changed' }, waits('pull_changed')],
    ['未マージで終了', { pr_status: 'closed' }, { standing: { group: 'closed', code: 'pull_closed' } }],
    ['マージ済み', { pr_status: 'merged' }, { standing: { group: 'result', code: 'merged' } }],
  ];
  for (const [name, overrides, rest] of cases) assert.ok(!leads(render(view(overrides, rest)), name), name);

  // 後から自動の修正に進んだ版では、サーバーが以前のやり取りを返さない。古い返答を補わない。
  const automatic = render(view({}, { exchange: undefined }));
  assert.ok(!automatic.includes(REPLIES));
  assertOrder(automatic, ['自動ではマージしません。', STATUS, '変更の概要']);
});

test('承認や指示ではないという説明は詳細で一度だけ示し、同じ比較と注意を繰り返さない', () => {
  const html = render(view());
  assert.equal(count(html, '承認や指示としては扱いません'), 1);
  assert.doesNotMatch(
    html.split('レビューと投稿の詳細')[0],
    /承認や指示としては|承認とは別です|レビューの結果で、承認|取り込んだだけでは|次にできること/,
  );
  for (const once of ['在庫 0 で注文', '在庫 3 で注文', note, '操作の比較', '残数の下限を設けました'])
    assert.equal(count(html, once), 1, once);
});

test('成功ではない CI、終えていないレビュー、判定していない投稿は、理由を先頭の要点に残す', () => {
  const comment = {
    id: 'late',
    kind: 'comment' as const,
    author: 'octo',
    body: '単位も表示してください',
    url: `${pull}#issuecomment-1`,
    updated_at: '2026-01-02T03:04:05Z',
    trusted: true,
  };
  const detail = view(
    {
      pr_feed: feed({ ci: 'none', comments: [comment], partial: true }),
      pr_review: review({ phase: 'incomplete', summary: '時間内に終わりませんでした' }),
    },
    {
      standing: { group: 'attention', code: 'review_incomplete' },
      pull_posts: { received: [], pending: [{ id: 'late', reason: 'late' }], excluded: [] },
    },
  );
  const html = render(detail);
  assertOrder(opening(html), [
    '報告なし',
    '合格とは扱いません',
    '未完了',
    '問題がないとは扱いません',
    '1 件・一部のみ',
    'レビューの内訳にない投稿が 1 件あります',
    '指摘がないことを示しません',
    '時間内に終わりませんでした',
  ]);
  // 投稿の原文は、GitHub で確かめるリンクと一緒に、詳細で読める。
  assert.ok(!opening(html).includes(comment.body));
  assertOrder(html, ['レビューと投稿の詳細', '単位も表示してください', `href="${comment.url}"`]);
});

test('前の版の成功を、今の版の成功に見せない', () => {
  const html = render(
    view(
      { pr_feed: feed({ head: previous }), pr_review: review({ head: previous, phase: 'applied' }) },
      { standing: { group: 'active', code: 'pull_created' } },
    ),
  );
  // 返答を先に読めても、自動の確認を待つことを、その前に伝える。
  assert.ok(leads(html));
  assertOrder(html, ['PR #7', 'feedc0de', '自動の確認を待っています', 'マージは待ってください', REPLIES]);
  const status = html.split(STATUS)[1].split('指摘と動作の確認')[0];
  assertOrder(status, ['今の版の結果ではありません', '今の版のレビュー結果はありません']);
  for (const shown of [opening(html), status]) assert.doesNotMatch(shown, /text-success|要対応の指摘なし/);
});

test('PR に入った記録のない修正版と、直している途中を、発行した版に見せない', () => {
  const unissued = { pr_head: undefined, pr_status: undefined, pr_feed: undefined, pr_review: undefined };
  const missing = 'この版が PR に入った記録はありません';
  const waiting = render(view({ ...unissued, state: 'ready' }, { actions: ['publish'], standing: undefined }));
  assertOrder(waiting, ['PR #7', '前に発行した版', 'beadfeed', '今の版の変更', missing]);

  // 直している間に残る差分は、発行済みの版のことがある。返答も、まだないと示す。
  const exchange = { asked: event(5, 'revise', '在庫が足りないと負の数になります') };
  const running = { ...unissued, state: 'running', stage: 'implement' } as const;
  const revising = render(view(running, { actions: ['pause'], standing: undefined, exchange }));
  assertOrder(revising, ['前に発行した版', '在庫が足りないと', '採用した返答はまだありません', '未判定']);
  assert.ok(!revising.includes(missing));
});

test('この画面で差分を承認する依頼では、今までの見出しと順、比較の要約を変えない', () => {
  const local = {
    pr_first: undefined,
    published_url: undefined,
    pr_head: undefined,
    pr_previous: undefined,
    pr_status: undefined,
    pr_feed: undefined,
    pr_review: undefined,
    state: 'ready',
  } as const;
  const html = render(view(local, { actions: ['accept', 'revise'], standing: undefined }));
  assertOrder(html, [
    'この差分を承認するかを決めてください',
    '修正の確認',
    '今の版の変更',
    '残数は 0 未満にしない',
    '検証とAI の総合判断',
    note,
    '検証 1 の動作比較',
    '選んだ後に進む先',
  ]);
  assert.doesNotMatch(html, /PR #|PR の確認状況|Sacty への指摘と返答|指摘と動作の確認/);
});

test('PR の番号は、GitHub の PR だと確かめた URL からだけ読む', () => {
  assert.equal(pullNumber(pull), '7');
  for (const url of [
    undefined,
    'https://github.com/example/shop/issues/7',
    'https://github.com.example.com/example/shop/pull/7',
    `${pull}?next=1`,
    'javascript:alert(1)//pull/7',
  ])
    assert.equal(pullNumber(url), null, url);
});
