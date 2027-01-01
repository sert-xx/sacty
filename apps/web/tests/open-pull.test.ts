import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionLabel,
  arrangeActions,
  availableActions,
  footerNote,
  publishNote,
  pullEntry,
} from '@/features/actions/available';
import { outcomes } from '@/features/detail/focus';
import { openPull } from '@/features/detail/open-pull';
import { pullActivity } from '@/features/detail/pull';
import { pullNotice, viewStatus } from '@/features/detail/pull-notice';
import type {
  Detail,
  PostReason,
  PullFeed,
  PullReview,
  Standing,
  StandingCode,
  StandingGroup,
  Task,
} from '@/lib/types';

const head = 'feedc0de'.repeat(5);
const previous = 'beadfeed'.repeat(5);

const feed = (overrides: Partial<PullFeed> = {}): PullFeed => ({
  head,
  status: 'open',
  draft: true,
  ci: 'success',
  comments: [],
  partial: false,
  ...overrides,
});

const review = (phase: PullReview['phase'] = 'clear'): PullReview => ({
  head,
  round: 1,
  phase,
  summary: '',
  seen: [],
  comments: [],
  ci: 'success',
});

/** 発行した版のまま開き、レビューと CI が揃った PR。 */
const task = (overrides: Partial<Task> = {}): Task => ({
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
  agent_names: { decide: 'judge' },
  context_digest: 'c'.repeat(64),
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 1,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  pr_first: true,
  github: 'example/shop',
  published_url: 'https://github.com/example/shop/pull/7',
  pr_head: head,
  pr_status: 'open',
  pr_feed: feed(),
  pr_review: review(),
  ...overrides,
});

const standing = (code: string, group: StandingGroup = 'attention'): Standing => ({
  group,
  code: code as StandingCode,
});

const view = (
  code: string | undefined,
  overrides: Partial<Task> = {},
  rest: Partial<Omit<Detail, 'task'>> = {},
): Detail => ({
  task: task(overrides),
  history: [],
  actions: ['reconcile', 'revise'],
  decision: { verdict: 'pass' },
  standing: code === undefined ? undefined : standing(code),
  ...rest,
});

/** 詳細と操作の欄が出す、すべての文。 */
function told(detail: Detail): string {
  const notice = pullNotice(detail) ?? assert.fail('案内がない');
  const footer = footerNote(detail.task, Boolean(detail.source_warning), detail);
  const next = pullActivity(detail)?.next ?? [];
  return [viewStatus(detail).label, notice.title, notice.body, notice.more, footer, ...next].join('\n');
}

const invites = /マージすると完了|人が PR をマージします|マージ待ち/;

test('マージに進めると案内するのは、今の版のレビューと CI が揃ったときだけにする', () => {
  const ready = view('pull_ready');
  assert.match(told(ready), /下書きを解除し、PR をマージすると完了です。Approve だけでは完了になりません/);
  assert.equal(pullEntry(ready), 'default');

  const waiting: [code: string, overrides: Partial<Task>, title: RegExp][] = [
    ['pull_created', { pr_feed: undefined, pr_review: undefined }, /自動の確認を待っています/],
    ['pull_unreviewed', { pr_review: undefined }, /レビュー結果はまだありません/],
    ['pull_unconfirmed', { pr_feed: feed({ status: 'closed' }) }, /今の状態を確認できていません/],
    ['pull_fix', { pr_review: review('fix') }, /修正候補はまだ PR に入っていません/],
    ['ci_failed', { pr_feed: feed({ ci: 'failure' }) }, /CI が失敗/],
    ['pull_attention', { pr_review: review('attention') }, /人の確認を求めています/],
    ['review_incomplete', { pr_review: review('incomplete') }, /レビューを終えられていません/],
    ['pull_undrafted', { pr_feed: feed({ draft: false }) }, /下書きが解除されています/],
    ['posts_unconfirmed', { pr_feed: feed({ partial: true }) }, /確認できていないもの/],
    ['ci_pending', { pr_feed: feed({ ci: 'pending' }) }, /CI の結果を待っています/],
    ['ci_unknown', { pr_feed: feed({ ci: 'unknown' }) }, /CI の結果を確認できていません/],
    ['ci_none', { pr_feed: feed({ ci: 'none' }) }, /CI の報告はありません/],
    // 新しい版のサービスが返した、知らない理由。
    ['pull_locked', {}, /PR の状態を確認してください/],
    ['constructor', {}, /PR の状態を確認してください/],
  ];
  for (const [code, overrides, title] of waiting) {
    const detail = view(code, overrides);
    const notice = pullNotice(detail);
    assert.match(notice?.title ?? '', title, code);
    assert.doesNotMatch(told(detail), invites, code);
    // 操作の欄は、案内と同じ見出しを使う。
    assert.equal(footerNote(detail.task, false, detail), notice?.title, code);
    // 完了の条件は、勧めずに事実として残す。
    assert.match(new Map(notice?.facts).get('完了の条件') ?? '', /マージされたのを確かめること/, code);
  }
});

test('PR を開くことを主操作にするのは、人が GitHub で確かめる番だけにする', () => {
  assert.equal(pullEntry(view('ci_pending', { pr_feed: feed({ ci: 'pending' }) })), 'outline');
  assert.equal(pullEntry(view('pull_unreviewed', { pr_review: undefined })), 'outline');
  assert.equal(pullEntry(view('pull_fix', { pr_review: review('fix') })), 'outline');
  assert.equal(pullEntry(view('ci_failed', { pr_feed: feed({ ci: 'failure' }) })), 'default');
});

test('修正候補は、自動で直し始めるか、人が決めるかを分ける', () => {
  const proposed = { pr_review: review('fix') };
  const starting = pullNotice(view('pull_fix', proposed, { standing: standing('pull_fix', 'active') }));
  assert.equal(starting?.tone, 'active');
  assert.match(starting?.body ?? '', /候補が入らないまま.*自動の修正が始まるのを待って/);
  const asked = pullNotice(view('pull_fix', proposed));
  assert.equal(asked?.tone, 'attention');
  assert.match(asked?.body ?? '', /直すかを決めてください/);
  const lifted = pullNotice(view('pull_fix', { ...proposed, pr_feed: feed({ draft: false }) }));
  assert.match(lifted?.body ?? '', /自動では直しません/);
  assert.match(lifted?.more ?? '', /^直すときは、先に GitHub で PR を下書きに戻して/);
});

test('下書きの解除を、レビューや CI が済んだことに見せない', () => {
  const lifted = view('pull_undrafted', {
    pr_feed: feed({ draft: false, ci: 'pending' }),
    pr_review: undefined,
  });
  assert.match(
    pullNotice(lifted)?.body ?? '',
    /自動のレビューと修正は行いません。.*CI は「実行中」です。今の版のレビュー結果はありません。$/,
  );
});

test('停止、参照元の警告、確認の失敗、レビューの後の投稿は、マージに進めるという案内より優先する', () => {
  const outputs: Task['outputs'] = [{ ref: 'a@3', kind: 'trial', digest: 'd', title: '試作', withdrawn: true }];
  const stopped = view('pull_ready', { outputs });
  const warned = view('pull_ready', {}, { source_warning: '参照元を確認できません' });
  for (const held of [stopped, warned]) {
    assert.equal(pullNotice(held)?.title, 'この PR はマージしないでください');
    assert.match(footerNote(held.task, Boolean(held.source_warning), held), /^この PR はマージしないで/);
    assert.doesNotMatch(told(held), invites);
    assert.equal(pullEntry(held), 'outline');
    assert.equal(viewStatus(held).tone, 'hold');
  }
  assert.equal(viewStatus(warned).label, '参照元を要確認');

  const failing = view('pull_ready', { pr_watch_failed: true });
  assert.equal(openPull(failing)?.code, 'pull_unconfirmed');
  assert.doesNotMatch(told(failing), invites);

  const posted = (reason: PostReason) =>
    view('pull_ready', {}, { pull_posts: { received: [], pending: [{ id: 'new', reason }], excluded: [] } });
  for (const reason of ['late', 'edited', 'crowded', 'asked'] as const) {
    assert.equal(openPull(posted(reason))?.code, 'posts_unconfirmed', reason);
    assert.doesNotMatch(told(posted(reason)), invites, reason);
  }
  // 指摘なしで終えたレビューの後にサーバーが確認を求めたら、保留の理由ではなく投稿を読んでもらう。
  const asked = view('pull_attention');
  assert.equal(openPull(asked)?.code, 'posts_unconfirmed');
  assert.doesNotMatch(told(asked), /保留の理由/);
  // 本文のない Approve と、扱い済みの投稿は、判断を止めない。
  for (const reason of ['empty', 'seen'] as const)
    assert.equal(openPull(posted(reason))?.code, 'pull_ready', reason);
});

test('前の版のサーバーでは、レビュー済みの記録があっても、マージに進めるとは推測しない', () => {
  const codes: [overrides: Partial<Task>, code: string][] = [
    [{}, 'unknown'],
    [{ pr_review: undefined }, 'pull_unreviewed'],
    [{ pr_review: review('fix') }, 'pull_fix'],
    [{ pr_feed: feed({ draft: false }) }, 'pull_undrafted'],
    [{ pr_watch_failed: true }, 'pull_unconfirmed'],
  ];
  for (const [overrides, code] of codes) {
    const former = view(undefined, overrides);
    assert.equal(openPull(former)?.code, code);
    assert.doesNotMatch(told(former), invites, code);
  }
  assert.equal(pullEntry(view(undefined)), 'default');
});

test('開いていない PR では、サーバーの区分が変わっても、確かめた事実を示す', () => {
  const closed = view('pull_closed', { pr_status: 'closed' }, { standing: standing('pull_closed', 'closed') });
  assert.equal(openPull(closed), null);
  assert.match(
    pullNotice(closed)?.body ?? '',
    /完了していません.*開き直して.*やめるときは、PR の操作は要りません/,
  );
  assert.equal(pullEntry(closed), 'outline');
  const changed = view('pull_changed', { pr_status: 'changed' });
  assert.match(pullNotice(changed)?.body ?? '', /完了とは扱いません/);
  const merged = view('merged', { pr_status: 'merged' });
  assert.match(pullNotice(merged)?.body ?? '', /この依頼は完了です/);
  assert.ok(!new Map(pullNotice(merged)?.facts).has('完了の条件'));
});

test('レビュー中と、レビューが止まった後は、マージを促さない', () => {
  const observing = { state: 'running', stage: 'observe', pr_review: review('observing') } as const;
  const reviewing = view(undefined, observing, { standing: standing('pull_reviewing', 'active') });
  assert.match(pullNotice(reviewing)?.body ?? '', /結果が出るまで、マージは待ってください。$/);
  assert.doesNotMatch(told(reviewing), invites);
  const stopped = view('paused', { ...observing, state: 'paused' });
  assert.match(pullNotice(stopped)?.body ?? '', /問題がないとは扱いません。$/);
});

test('修正の途中で前の版がマージされたら、どの段階でも、同じ PR に反映できるように見せない', () => {
  const behind = (overrides: Partial<Task>, actions: Detail['actions'], group: StandingGroup = 'attention') =>
    view(
      undefined,
      {
        pr_head: undefined,
        pr_status: undefined,
        pr_previous: previous,
        pr_feed: feed({ head: previous, status: 'merged' }),
        pr_review: undefined,
        ...overrides,
      },
      { actions, standing: standing('previous_merged', group) },
    );
  const problem = { code: 'timeout', message: '止まりました' };
  const cases = [
    behind({ state: 'running', stage: 'implement' }, ['pause', 'cancel'], 'active'),
    behind({ state: 'paused', stage: 'implement' }, ['resume', 'cancel']),
    behind({ state: 'blocked', stage: 'implement', problem }, ['retry', 'revise', 'cancel']),
    behind({ state: 'ready' }, ['publish', 'revise', 'cancel']),
  ];
  for (const detail of cases) {
    const { state } = detail.task;
    assert.deepEqual(viewStatus(detail), { label: '修正前の版がマージ済み', tone: 'attention' }, state);
    assert.match(told(detail), /この PR には反映できません.*新しい依頼に/, state);
    assert.match(
      footerNote(detail.task, false, detail),
      /マージ済みです。今回の修正版は反映されていません/,
      state,
    );
    assert.doesNotMatch(told(detail), /自動で更新|同じドラフト PR を更新/, state);
    // 操作は減らさず、続けることを主操作として勧めない。
    const { primary } = arrangeActions(availableActions(detail, false), detail.task);
    assert.equal(primary, undefined, state);
  }
  const revise = new Map(outcomes(cases[2])).get('修正を依頼') ?? '';
  assert.match(revise, /同じ PR には反映できません/);

  // 失敗した公開の再試行は、更新ではなく照合として示す。
  const failed = behind({ state: 'ready', problem: { code: 'publish', message: '権限がありません' } }, [
    'publish',
  ]);
  assert.equal(actionLabel('publish', failed.task), 'マージ済みの PR と照合');
  assert.equal(arrangeActions(['publish', 'cancel'], failed.task).primary, 'publish');
  assert.match(publishNote('publish', failed.task), /PR の作成、更新、マージは行いません/);
});
