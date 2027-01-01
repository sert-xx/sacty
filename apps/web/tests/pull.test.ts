import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { actionLabel, availableActions, footerNote } from '@/features/actions/available';
import { pipeline, taskStatus } from '@/features/detail/model';
import { NavigationProvider } from '@/features/detail/parts';
import { MAX_POSTS, postLink, pullActivity, visibleText } from '@/features/detail/pull';
import { pullNotice } from '@/features/detail/pull-notice';
import { pullProof } from '@/features/detail/pull-proof';
import { PullPanel } from '@/features/detail/pull-view';
import { reviewsPull, updatesPull } from '@/lib/publication';
import type {
  Detail,
  Judgment,
  OtherPost,
  PostReason,
  PullComment,
  PullFeed,
  PullPosts,
  PullReview,
  Report,
  Task,
} from '@/lib/types';

const head = 'feedc0de'.repeat(5);
const previous = 'beadfeed'.repeat(5);
const pull = 'https://github.com/example/shop/pull/7';

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 5,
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
    pr_status: 'open',
    ...overrides,
  };
}

const detail = (
  overrides: Partial<Task> = {},
  actions: Detail['actions'] = [],
  pull_posts?: PullPosts,
): Detail => ({
  task: task(overrides),
  history: [],
  actions,
  decision: { verdict: 'pass' },
  pull_posts,
});

/** レビューと CI が揃い、人が GitHub で判断する段階だとサーバーが示した依頼。 */
const ready = (...parts: Parameters<typeof detail>): Detail => ({
  ...detail(...parts),
  standing: { group: 'attention', code: 'pull_ready' },
});

/** 投稿の扱い。選ぶ規則はサーバーの試験で確かめるので、ここでは選んだ結果を渡す。 */
const sorted = (parts: Partial<PullPosts>): PullPosts => ({
  received: [],
  pending: [],
  excluded: [],
  ...parts,
});
const others = (reason: PostReason, ...ids: string[]): OtherPost[] => ids.map((id) => ({ id, reason }));

const post = (id: string, overrides: Partial<PullComment> = {}): PullComment => ({
  id,
  kind: 'comment',
  author: 'octo',
  body: `${id} の本文`,
  url: `${pull}#issuecomment-1`,
  updated_at: '2026-01-02T03:04:05Z',
  trusted: true,
  ...overrides,
});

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
  summary: 'レビューの要点',
  seen: [],
  comments: [],
  ci: 'success',
  ...overrides,
});

const activityOf = (...parts: Parameters<typeof detail>) => {
  const activity = pullActivity(detail(...parts));
  assert.ok(activity);
  return activity;
};
const render = (...parts: Parameters<typeof detail>) =>
  renderToStaticMarkup(createElement(PullPanel, { view: detail(...parts) }));

test('取り込みもレビューもない依頼と、ほかの方式の依頼には欄を出さない', () => {
  assert.equal(render({}), '');
  assert.equal(render({ pr_first: undefined, pr_feed: feed(), pr_review: review() }), '');
});

test('取り込んだだけの状況を、レビュー済みや承認に見せない', () => {
  const taken = { pr_feed: feed({ comments: [post('new')] }) };
  const posts = sorted({ pending: others('unreviewed', 'new') });
  const { github, next, pending, review: result } = activityOf(taken, [], posts);
  assert.equal(result, null);
  assert.deepEqual(
    pending.map(({ id, label }) => [id, label]),
    [['new', '取り込みのみ']],
  );
  assert.deepEqual(
    github.map(({ label, tone }) => [label, tone]),
    [
      ['feedc0de', 'active'],
      ['成功', 'good'],
      ['1 件', 'idle'],
    ],
  );
  assert.match(next[0], /レビュー結果はまだありません/);
  const html = render({ pr_feed: feed() });
  assert.match(html, /今の版のレビュー結果はありません.*承認や指示としては扱いません/);
  assert.doesNotMatch(html, /承認済み|合格<|完了です/);
});

test('CI の報告なし、確認できない結果、取り込みの欠けを、問題なしに見せない', () => {
  const lines = (overrides: Partial<PullFeed>) => activityOf({ pr_feed: feed(overrides) }).github;
  for (const ci of ['none', 'pending', 'failure', 'unknown', 'skipped' as PullFeed['ci']] as const)
    assert.notEqual(lines({ ci })[1].tone, 'good', ci);
  assert.match(lines({ ci: 'none' })[1].text, /合格とは扱いません/);
  assert.equal(lines({ ci: 'skipped' as PullFeed['ci'] })[1].label, '確認できず');

  const partial = lines({ partial: true })[2];
  assert.deepEqual([partial.label, partial.tone], ['0 件・一部のみ', 'hold']);
  assert.match(partial.text, /指摘がないことを示しません/);
  assert.match(lines({ draft: false })[0].text, /下書きが解除されているため、自動のレビューと修正は行いません/);
});

test('投稿ごとに、サーバーが選んだ扱いと理由を示し、採否は推測しない', () => {
  const used = post('used', { kind: 'line', path: 'src/stock.mjs', line: 3, head });
  const before = post('edited');
  const asked = post('asked', { head: previous, request_changes: true });
  const comments = [
    used,
    { ...before, body: '書き直した' },
    asked,
    post('settled'),
    post('long', { truncated: true }),
    post('failed', { trusted: false, permission: 'failed' }),
    post('moved', { outdated: true }),
    post('future'),
  ];
  const stored = { pr_feed: feed({ comments }), pr_review: review({ comments: [used, before, asked] }) };
  const posts = sorted({
    received: [{ id: 'used' }, { id: 'edited', cut: true, since: 'edited' }],
    pending: [
      ...others('edited', 'edited'),
      ...others('asked', 'asked'),
      ...others('seen', 'settled'),
      ...others('late', 'long'),
    ],
    excluded: [
      ...others('failed', 'failed'),
      ...others('outdated', 'moved'),
      ...others('reopened' as PostReason, 'future'),
    ],
  });
  const { excluded, next, pending, review: result } = activityOf(stored, [], posts);
  const labels = (rows: readonly { id: string; label: string }[]) => rows.map(({ id, label }) => [id, label]);
  assert.deepEqual(labels(result?.posts ?? []), [
    ['used', 'レビューで参照'],
    ['edited', 'レビューで参照'],
  ]);
  assert.deepEqual(labels(pending), [
    ['edited', '編集後・未判定'],
    ['asked', '人に確認を依頼'],
    ['settled', '以前の確認で参照'],
    ['long', 'レビュー開始後に追加'],
  ]);
  assert.deepEqual(labels(excluded), [
    ['failed', '権限を未確認'],
    ['moved', '変更済みの箇所'],
    ['future', '扱いを判別できず'],
  ]);
  assert.match(excluded[0].reason, /照会できなかった/);
  assert.match(pending[3].note, /先頭だけ/);
  // 前に扱った投稿は、まだ判定していない投稿に数えない。
  assert.ok(next.some((text) => text.includes('レビューで判定していない投稿が 3 件')));

  const [shown, edited] = result?.posts ?? [];
  assert.match(shown.reason, /^投稿ごとの採否は記録していません。.*「要対応の指摘なし」です。$/);
  assert.match(edited.reason, /全文はレビューに渡せていません。この後に編集されています。$/);
  // 編集前の原文を示す。
  assert.equal(edited.body, before.body);
  assert.equal(shown.title, 'octo · 行へのコメント');
  assert.deepEqual(new Map(shown.facts).get('場所'), 'src/stock.mjs:3');
  assert.match(new Map(shown.facts).get('対象の版') ?? '', /^feedc0de（発行した版）$/);
});

test('前の版のサーバーが投稿の扱いを返さないときは、投稿がないようには見せない', () => {
  const comments = [post('new')];
  assert.match(render({ pr_feed: feed({ comments }) }), /このサーバーから受け取れていません/);
  for (const html of [
    render({ pr_feed: feed() }),
    render({ pr_feed: feed({ comments }) }, [], sorted({ pending: others('unreviewed', 'new') })),
  ])
    assert.doesNotMatch(html, /受け取れていません/);
});

test('レビューのどの結果も承認と書かず、途中と不明な結果を問題なしにしない', () => {
  const phases = ['clear', 'attention', 'fix', 'incomplete', 'applied'] as const;
  const status = (phase: PullReview['phase'], more: Partial<Task> = {}) =>
    activityOf({ pr_review: review({ phase }), ...more }).review;
  assert.deepEqual(
    phases.map((phase) => status(phase)?.label),
    ['要対応の指摘なし', '人の判断待ち', '修正候補・未反映', '未完了', '修正を開始'],
  );
  assert.match(status('clear')?.note ?? '', /承認ではありません/);
  for (const phase of ['observing', 'deciding', 'archived' as PullReview['phase']] as const)
    assert.equal(status(phase)?.tone, 'hold', phase);
  assert.equal(status('observing')?.label, '途中で停止');
  assert.equal(status('observing', { state: 'running', stage: 'observe' })?.label, '観点ごとに確認中');
  for (const phase of phases)
    assert.doesNotMatch(render({ pr_review: review({ phase }) }), /承認済み|完了です/);
});

const report = (lens: Report['lens'], signals: Report['signals'] = {}): Report => ({
  lens,
  digest: 'd',
  summary: `${lens} の要点`,
  signals,
});

test('観点ごとの要点、採否とその理由、修正候補を示し、届いていない観点を分ける', () => {
  const signal = { file: 'src/stock.mjs', line: 3, fact: '負の数になる', impact: '誤表示', uncertainty: '' };
  const judgment: Judgment = {
    verdict: 'change',
    action: '下限を設けてください',
    responses: [
      { ref: 'acceptance-1', use: 'fix', reason: '条件に反する' },
      { ref: 'acceptance-2', use: 'ask', reason: '単位が不明' },
    ],
    corrections: [
      { refs: ['acceptance-1'], basis: 'explicit', source: '0 未満にしない', example: '-1', expected: '0' },
    ],
  };
  const reports = { acceptance: report('acceptance', { 'acceptance-1': signal, 'acceptance-2': signal }) };
  const pr_review = review({ phase: 'fix', reports, judgment, repair: '下限を 0 にする' });
  const html = render({ pr_review }, ['reconcile', 'revise']);
  assert.match(html, /要修正.*下限を設けてください.*修正候補.*受け入れ条件.*acceptance の要点/);
  assert.match(html, /条件に反する.*保留・人に確認.*単位が不明/);
  assert.match(html, /未着.*この観点の報告はありません/);
  assert.match(html, /まだ差分にも PR にも反映していません/);
  assert.ok(html.includes('下限を 0 にする'));
});

test('修正の指示は、実装担当に渡したものと、これから渡せるものだけを示す', () => {
  const repair = '下限を 0 にする';
  const shown = (phase: PullReview['phase'], more: Partial<Task> = {}) =>
    render({ pr_review: review({ phase, repair }), ...more }).includes(repair);
  assert.equal(shown('fix'), true);
  // 自動修正を見送って人に渡した後と、PR が終わった後は、もう渡らない。
  assert.equal(shown('attention'), false);
  for (const pr_status of ['merged', 'closed', 'changed'] as const)
    assert.equal(shown('fix', { pr_status }), false, pr_status);
  const applied = review({ head: previous, phase: 'applied', repair });
  assert.ok(render({ pr_previous: previous, pr_review: applied }).includes(repair));
});

test('変更の要求の件数は、総合判断の結果によらず残す', () => {
  const comments = [post('demand', { request_changes: true }), post('other')];
  const demands = (parts: Partial<PullReview>) =>
    new Map(activityOf({ pr_review: review(parts) }).review?.facts).get('変更の要求');
  for (const phase of ['clear', 'attention', 'fix'] as const)
    assert.equal(demands({ phase, comments }), '1 件', phase);
  assert.equal(demands({ comments: [post('other')] }), undefined);
});

test('総合判断の担当がいないときは、意見を助言だけとして示す', () => {
  const opinion = { verdict: 'pass' as const, summary: '問題は見当たりません', findings: [] };
  const opinions = { scope: { lens: 'scope' as const, digest: 'd', opinion } };
  const stored = { agent_names: { review: 'reviewer' }, pr_review: review({ phase: 'attention', opinions }) };
  const html = render(stored);
  assert.match(html, /観点ごとの助言.*採否は決めていません.*指摘なし.*問題は見当たりません/);
  assert.doesNotMatch(html, /合格</);
  assert.deepEqual(
    activityOf(stored).review?.advice.map(({ label }) => label),
    ['未着', '指摘なし', '未着'],
  );
});

test('前の版の取り込みとレビューを、今の版の結果に見せない', () => {
  const comment = post('used');
  const old = {
    pr_previous: previous,
    pr_feed: feed({ head: previous, comments: [comment] }),
    pr_review: review({ head: previous, phase: 'applied', comments: [comment] }),
  };
  const posts = sorted({ received: [{ id: 'used' }], pending: others('seen', 'used') });
  for (const more of [{}, { state: 'running', stage: 'implement', pr_head: undefined, pr_status: undefined }]) {
    const stored = { ...old, ...(more as Partial<Task>) };
    const { github, past, pending, review: result } = activityOf(stored, [], posts);
    assert.equal(result, null);
    assert.deepEqual([past?.label, past?.tone], ['修正を開始', 'idle']);
    assert.match(github[0].text, /前に発行した版の記録です/);
    // 前の版の CI の成功も、成功の印では示さない。
    assert.deepEqual([github[1].tone, github[1].text], ['idle', '今の版の結果ではありません。']);
    assert.deepEqual(
      pending.map(({ label }) => label),
      ['以前の確認で参照'],
    );
  }
  assert.match(render(old, [], posts), /ほかの版（beadfeed）のレビュー.*今の版の結果ではありません/);
  // 前の版で参照した投稿も入る欄なので、使わなかったとは書かない。
  const outside = render(old, [], sorted({ received: [{ id: 'used' }], excluded: others('seen', 'used') }));
  assert.match(outside, /現在はレビュー対象外の投稿 · 1 件.*以前の確認で参照/);
  assert.doesNotMatch(outside, /使わない投稿/);
});

test('レビューの後に CI だけが変わったら、二つの時点を短く示し、古い要点の全文は内訳に残す', () => {
  const summary = 'どの観点からも指摘はありませんでした。GitHub の CI は終わっておらず、結果は未確認です';
  const pr_review = review({ ci: 'pending', summary });
  const times = 'CI はレビュー開始時「実行中」、最後の取り込みで「成功」でした。';
  const note = `${times}次の要点は、書いた時点の記録です。`;
  const states: Partial<Task>[] = [{}, { pr_status: 'merged' }, { pr_watch_failed: true }];
  for (const more of states) {
    const [shown, details] = render({ pr_feed: feed(), pr_review, ...more }).split('<details');
    assert.ok(shown.includes(times) && !shown.includes(summary), JSON.stringify(more));
    assert.ok(!shown.includes('次の要点は'), JSON.stringify(more));
    assert.ok(details.includes('レビューの内訳') && details.includes(summary), JSON.stringify(more));
  }
  // 対応が要る理由は、CI が変わっても、マージするまで折りたたまない。
  for (const phase of ['attention', 'fix', 'incomplete'] as const)
    for (const more of [{}, { pr_status: 'closed' as const }, { pr_watch_failed: true as const }]) {
      const stored = { pr_feed: feed(), pr_review: { ...pr_review, phase }, ...more };
      const [shown] = render(stored).split('<details');
      const place = shown.indexOf(note);
      assert.ok(place >= 0 && place < shown.indexOf(summary), `${phase} ${JSON.stringify(more)}`);
    }
  // 後から失敗した CI は、要点を内訳に移しても、今の失敗として示す。
  const failed = { pr_feed: feed({ ci: 'failure' }), pr_review };
  const { label, tone } = activityOf(failed).github[1];
  assert.deepEqual([label, tone], ['失敗', 'attention']);
  assert.match(render(failed).split('<details')[0], /最後の取り込みで「失敗」でした/);

  const change = (parts: Partial<Task>) => activityOf({ pr_review, ...parts }).review?.ciChange;
  // 差がないときと、同じ先端の取り込みがないときは、変わったとは書かない。
  for (const pr_feed of [undefined, feed({ ci: 'pending' }), feed({ head: previous })])
    assert.equal(change({ pr_feed }), '');
  const unknown = review({ ci: 'unknown' });
  assert.equal(change({ pr_feed: feed({ ci: 'skipped' as PullFeed['ci'] }), pr_review: unknown }), '');

  const old = { pr_feed: feed({ head: previous }), pr_review: { ...pr_review, head: previous } };
  assert.equal(activityOf({ ...old, pr_previous: previous }).past?.ciChange, note);
});

test('マージや変更を確かめた後は、どの結果も最後の記録として示し、次の操作を重ねて案内しない', () => {
  for (const pr_status of ['merged', 'closed', 'changed'] as const)
    for (const [phase, label] of [
      ['clear', '当時は「要対応の指摘なし」'],
      ['attention', '当時は「人の判断待ち」'],
      ['fix', '当時は「修正候補・未反映」'],
    ] as const) {
      const stored = { pr_status, pr_feed: feed(), pr_review: review({ phase }) };
      const { github, next, review: result } = activityOf(stored, ['reconcile']);
      // マージした版は、一時停止にも、対応が要るようにも見せない。
      assert.equal(github[0].tone, pr_status === 'merged' ? 'idle' : 'hold');
      assert.deepEqual([github[1].label, github[1].tone, next], ['当時は「成功」', 'idle', []], pr_status);
      assert.deepEqual([result?.label, result?.tone], [label, 'idle'], pr_status);
      // 当時の記録だという説明は、欄の先頭で一度だけ示す。
      const html = render(stored, ['reconcile']);
      assert.equal(html.split('ときの記録です。').length - 1, 1, pr_status);
      assert.equal(html.split('上の表示で確認してください。').length - 1, 1, pr_status);
      const [shown, details] = html.split('<details');
      assert.ok(shown.indexOf('ときの記録です。') < shown.indexOf('取り込んだ版'), pr_status);
      // 要点は、どちらか一方だけに出す。
      const places = [shown, details].map((part) => part.includes('レビューの要点'));
      assert.deepEqual(places, pr_status === 'merged' ? [false, true] : [true, false], pr_status);
    }
});

test('ほかの版の記録だけがあるときは、マージした版の記録だという説明を出さない', () => {
  const old = { pr_feed: feed({ head: previous }), pr_review: review({ head: previous }) };
  const { github, record } = activityOf({ ...old, pr_previous: previous, pr_status: 'merged' });
  assert.equal(record, '');
  assert.deepEqual([github[0].tone, github[1].text], ['hold', '今の版の結果ではありません。']);
  assert.match(github[0].text, /今の版の状況ではありません/);
});

test('自動確認に失敗している間は、前回の成功を今の成功に見せない', () => {
  const stored = { pr_watch_failed: true, pr_feed: feed(), pr_review: review() } as const;
  const { github, record, review: result } = activityOf(stored);
  assert.match(record, /^最後に確認できたときの記録です。.*自動確認に失敗しています.*GitHub で確認/);
  assert.equal(render(stored).split('自動確認に失敗しています').length - 1, 1);
  assert.equal(github[0].tone, 'hold');
  assert.deepEqual([github[1].label, github[1].tone], ['当時は「成功」', 'idle']);
  assert.deepEqual([result?.label, result?.tone], ['当時は「要対応の指摘なし」', 'hold']);

  const notice = pullNotice(detail(stored));
  assert.equal(notice?.tone, 'hold');
  assert.match(notice?.body ?? '', /^PR の自動確認に失敗しています。.*最後に確認できた時点.*履歴にあります/);
  assert.equal(footerNote(task(stored)), 'PR の今の状態を確認できていません。PR の自動確認に失敗しています');

  // 回復した後と、もう確かめないマージの後には示さない。
  for (const more of [{ pr_watch_failed: undefined }, { pr_status: 'merged' as const }]) {
    assert.doesNotMatch(pullNotice(detail({ ...stored, ...more }))?.body ?? '', /自動確認/);
    assert.doesNotMatch(footerNote(task({ ...stored, ...more })), /自動確認/);
  }
});

test('修正の途中で前の版がマージされたら、更新を待つ案内も、PR が残る案内も出さない', () => {
  const behind = {
    state: 'blocked',
    stage: 'implement',
    pr_head: undefined,
    pr_status: undefined,
    pr_previous: previous,
    pr_feed: feed({ head: previous, status: 'merged' }),
    pr_watch_failed: true,
  } as const;
  const notice = pullNotice(detail(behind, ['retry', 'revise', 'cancel']));
  assert.deepEqual([notice?.title, notice?.tone], ['修正の途中で、前の版がマージされました', 'attention']);
  assert.match(notice?.body ?? '', /^途中の修正は.*含まれず.*この PR には反映できません.*新しい依頼に/);
  assert.doesNotMatch(notice?.body ?? '', /残っています|自動で更新/);
  assert.match(activityOf(behind).github[0].text, /^マージ済みの、前に発行した版の記録です/);

  const canceled = pullNotice(detail({ ...behind, state: 'canceled' }));
  assert.equal(canceled?.title, '前に発行した版の PR はマージ済みです');
  // マージを確かめる前に止まった修正では、前の PR が残っている。
  const stopped = pullNotice(detail({ ...behind, pr_feed: undefined }));
  assert.match(stopped?.body ?? '', /^PR の自動確認に失敗しています.*前に発行した PR は残っています/);
});

test('次にできることは、サーバーが示した操作だけを案内する', () => {
  const next = (phase: PullReview['phase'], actions: Detail['actions']) =>
    activityOf({ pr_review: review({ phase }) }, actions).next.join('');
  assert.match(next('attention', ['reconcile', 'revise']), /「修正を依頼」/);
  assert.match(next('fix', ['reconcile', 'revise']), /自動で修正を始めます.*「修正を依頼」/);
  // 先にマージしたときの結果は、欄の上の案内が一度だけ伝える。
  const proposed = pullNotice(detail({ pr_review: review({ phase: 'fix' }) }, ['reconcile', 'revise']));
  assert.match(proposed?.body ?? '', /^先にマージすると、候補が入らないまま/);
  for (const phase of ['attention', 'fix', 'incomplete', 'applied'] as const)
    assert.doesNotMatch(next(phase, ['reconcile']), /「/, phase);
  // 下書きでなければ自動の修正は始まらない。
  const marked = activityOf({ pr_feed: feed({ draft: false }), pr_review: review({ phase: 'fix' }) });
  assert.match(marked.next[0], /自動では修正しません/);
  const cleared = pullActivity(ready({ pr_review: review() }, ['reconcile', 'revise']));
  assert.match(cleared?.next.join('') ?? '', /人が PR をマージします/);
  // 指摘がないという結果だけでは、マージに進めるとは案内しない。
  assert.doesNotMatch(next('clear', ['reconcile', 'revise']), /マージ/);
  // 受け付けられない修正の依頼へは案内せず、先に下書きへ戻してもらう。
  for (const phase of ['attention', 'fix'] as const) {
    const lifted = { pr_feed: feed({ draft: false }), pr_review: review({ phase }) };
    const text = activityOf(lifted, ['reconcile', 'revise']).next.join('');
    assert.match(text, /先に GitHub で PR を下書きに戻してください/, phase);
    assert.doesNotMatch(text, /「修正を依頼」/, phase);
  }
});

const candidate = {
  id: 'v1',
  digest: 'digest-1',
  paths: ['src/stock.mjs'],
  added: 1,
  deleted: 1,
  summary: '下限を設けた',
};

test('指摘の確認と、変わった動作、変わらなかった動作を、今の判断と実行の記録からだけ示す', () => {
  const adopted = { file: 'pull-1', line: 1, fact: '-1 と出る\u202e', impact: '0 と出る', uncertainty: '' };
  const reports = {
    scope: report('scope'),
    maintenance: report('maintenance'),
    earlier: report('earlier', { 'earlier-1': adopted }),
  };
  const judgment: Judgment = {
    verdict: 'pass',
    action: '',
    responses: [{ ref: 'earlier-1', use: 'keep', reason: '下限で止まる' }],
  };
  const record = { id: 'one', candidate_id: 'v1', digest: 'digest-1', inputs: '', reports, judgment };
  const changed = { input: '在庫 0 で 1 個注文', before: '-1', after: '0' };
  const kept = { input: '在庫 3 で 1 個注文', before: '2', after: '2' };
  const view: Detail = {
    ...detail({ candidate, decisions: [record], source_paths: ['src'] }),
    judgment,
    comparisons: [{ check: 1, rows: [changed, kept] }, { check: 2 }],
  };
  const proof = pullProof(view) ?? assert.fail('根拠がない');
  // 指摘の確認を先に示し、投稿を読んだ文の、並び順を変える文字は働かせない。
  assert.deepEqual(
    proof.groups.map(({ lens }) => lens),
    ['earlier', 'maintenance'],
  );
  const [answer] = proof.groups[0].rows;
  assert.deepEqual([answer.label, answer.fact], ['解消と判断', '-1 と出る\ufffd']);
  assert.deepEqual([proof.changed, proof.kept, proof.operation], [[changed], [kept], null]);

  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const show = (shown: Detail) =>
    renderToStaticMarkup(
      createElement(NavigationProvider, { value: navigation }, createElement(PullPanel, { view: shown })),
    );
  const html = show(view);
  assert.match(html, /指摘と動作の確認.*発行した版の記録です.*下限で止まる.*公開後レビュー 1 の修正 1/);
  assert.match(html, /結果が変わった例 · 1 件.*変更前と同じ結果の例 · 1 件.*ここにない動作は比べていません/);
  assert.match(html, /未確認の点と注意 · 2 件.*範囲の外での利用や影響は未確認.*検証 2 の動作は/);

  // 今の判断がなければ、前の判断の結論を引き継がない。比べた結果がなければ、維持したとも書かない。
  const undecided = { ...view, judgment: undefined, comparisons: undefined };
  assert.deepEqual(pullProof(undecided)?.groups, []);
  assert.match(show(undecided), /比べられた結果はありません/);
  assert.doesNotMatch(show(undecided), /解消と判断|同じ結果の例/);
});

test('根拠は、PR との関係が分かる版にだけ示し、違う版の結果に見せない', () => {
  const scope = (overrides: Partial<Task>) =>
    pullProof(detail({ candidate, check_notes: ['注意'], ...overrides }))?.scope;
  assert.equal(scope({}), '発行した版の記録です。');
  assert.equal(
    scope({ state: 'running', pr_review: review({ phase: 'observing' }) }),
    '発行した版の記録です。',
  );
  assert.match(scope({ pr_status: 'changed' }) ?? '', /今の先端は別の版/);
  const revised = { pr_head: undefined, pr_status: undefined, pr_previous: previous };
  assert.match(scope({ ...revised, state: 'ready' }) ?? '', /まだ PR に入っていない版/);
  const problem = { code: 'publish_unconfirmed', message: '' };
  assert.match(scope({ ...revised, state: 'publishing', problem }) ?? '', /確認できていない版/);
  // 作り直している間と、ほかの方式の依頼には出さない。
  assert.equal(scope({ ...revised, state: 'running', stage: 'implement' }), undefined);
  assert.equal(scope({ pr_first: undefined }), undefined);
  assert.equal(pullProof(detail({ candidate })), null);
});

test('使えない版では、レビューのどの結果からも、マージや自動の修正を勧めない', () => {
  const trial = { ref: 'a@3', kind: 'trial' as const, digest: 'd', title: '試作' };
  const outputs = [{ ...trial, withdrawn: true }];
  const actions: Detail['actions'] = ['reconcile', 'revise'];
  const next = (view: Detail) => pullActivity(view)?.next.join('') ?? '';
  for (const phase of ['clear', 'attention', 'fix', 'incomplete', 'applied'] as const) {
    const stored = { pr_feed: feed(), pr_review: review({ phase }) };
    const warned = { ...detail(stored, actions), source_warning: '参照元を確認できません' };
    for (const view of [detail({ ...stored, outputs }, actions), warned]) {
      assert.match(
        next(view),
        /^レビューの結果にかかわらず、この PR はマージしないで.*自動では直しません/,
        phase,
      );
      assert.doesNotMatch(next(view), /「修正を依頼」|修正を始めます|マージを判断|人が PR をマージ/, phase);
    }
  }
  assert.match(next(ready({ outputs: [trial], pr_review: review() }, actions)), /人が PR をマージします/);
  // 停止は、マージに進めるというサーバーの案内より優先する。
  assert.doesNotMatch(next(ready({ outputs, pr_review: review() }, actions)), /人が PR をマージします/);

  const pr_review = review({ phase: 'observing' });
  const reviewing = detail({ state: 'running', stage: 'observe', outputs, pr_review }, ['pause', 'cancel']);
  const notice = pullNotice(reviewing);
  assert.deepEqual([notice?.title, notice?.tone], ['発行した版をレビューしています', 'hold']);
  assert.match(
    notice?.body ?? '',
    /^PR と差分は変わりません。この PR はマージしないでください。.*再開してから/,
  );
  assert.doesNotMatch(notice?.body ?? '', /マージは人が GitHub で行います/);
  assert.match(footerNote(reviewing.task), /レビューしています.*引き継ぎは停止中です$/);
});

test('投稿の HTML、制御文字、並び順を変える文字、偽のリンクを働かせない', () => {
  assert.equal(visibleText('a\r\nb\u001b[31mc\u202ed\te'), 'a\nb\ufffd[31mc\ufffdd\te');
  const body = '<a href="https://evil.example">承認済み</a>\u001b[2J\u202e';
  const comments = [
    post('bad', { author: '<b>octo</b>', body, url: 'https://evil.example/pull/7#issuecomment-1' }),
  ];
  const stored = { pr_feed: feed({ comments }), pr_review: review({ summary: `<i>${body}</i>` }) };
  const html = render(stored, [], sorted({ pending: others('late', 'bad') }));
  assert.doesNotMatch(html, /<a |<b>|<i>/);
  assert.ok(!html.includes('\u001b') && !html.includes('\u202e'));
  assert.match(html, /&lt;b&gt;octo.*リンクを表示していません/);

  for (const place of ['issuecomment-1', 'pullrequestreview-2', 'discussion_r3'])
    assert.equal(postLink(`${pull}#${place}`, pull), `${pull}#${place}`);
  for (const url of [
    pull,
    `${pull}1#issuecomment-1`,
    `${pull}#issuecomment-1?next=evil`,
    'https://github.com/example/other/pull/7#issuecomment-1',
    'javascript:alert(1)',
  ])
    assert.equal(postLink(url, pull), null, url);
  assert.equal(postLink(`${pull}#issuecomment-1`, undefined), null);
  const good = sorted({ pending: others('unreviewed', 'good') });
  const linked = render({ pr_feed: feed({ comments: [post('good')] }) }, [], good);
  assert.ok(linked.includes(`href="${pull}#issuecomment-1"`));
});

test('多くの投稿はサーバーが選んだ順に絞り、残りの件数を示す', () => {
  const comments = Array.from({ length: MAX_POSTS + 3 }, (_, index) => post(`post-${index}`));
  const latest = comments.map(({ id }) => id).reverse();
  const posts = sorted({ pending: others('unreviewed', ...latest) });
  const html = render({ pr_feed: feed({ comments }) }, [], posts);
  assert.ok(html.includes(`post-${MAX_POSTS + 2} の本文`) && !html.includes('post-2 の本文'));
  assert.match(html, /残り (<!-- -->)?3(<!-- -->)? 件は GitHub で確認/);
});

test('発行した版のレビュー中は、PR の作成や更新、依頼の取り消しに見せない', () => {
  for (const pr_previous of [undefined, previous]) {
    const reviewing = { state: 'running' as const, stage: 'observe' as const, pr_previous };
    const view = detail({ ...reviewing, pr_review: review({ phase: 'observing' }) }, ['pause', 'cancel']);
    const { task: t } = view;
    assert.deepEqual([reviewsPull(t), updatesPull(t)], [true, false]);
    const notice = pullNotice(view);
    assert.equal(notice?.title, '発行した版をレビューしています');
    assert.match(notice?.body ?? '', /PR と差分は変わりません.*承認ではなく/);
    assert.equal(taskStatus(t).label, 'PR をレビュー中');
    assert.deepEqual([pipeline(t).at(-1)?.label, pipeline(t).at(-1)?.status], ['PR で承認', 'current']);
    assert.match(footerNote(t), /発行した版をレビューしています/);
    // どちらの操作もレビューだけを止めるので、1 つにまとめる。
    assert.deepEqual(availableActions(view, true), ['pause']);
    assert.equal(actionLabel('pause', t), 'レビューを止める');
  }
  const ended = review({ phase: 'incomplete' });
  const title = (state: Task['state']) => pullNotice(detail({ state, pr_review: ended }))?.title;
  assert.equal(title('cleaning'), '発行した版のレビューの後片付けをしています');
  assert.equal(title('blocked'), '発行した版のレビューが止まっています');
  // 修正に進んだ後は、今までどおり同じ PR の更新として扱う。
  const applied = review({ head: previous, phase: 'applied' });
  const repairing = task({ state: 'running', pr_head: undefined, pr_previous: previous, pr_review: applied });
  assert.deepEqual([reviewsPull(repairing), updatesPull(repairing)], [false, true]);
  assert.equal(actionLabel('pause', repairing), '一時停止');
});
