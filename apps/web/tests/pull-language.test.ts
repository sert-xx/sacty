import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { footerNote } from '@/features/actions/available';
import { openPull } from '@/features/detail/open-pull';
import { NavigationProvider } from '@/features/detail/parts';
import { MAX_POSTS, pullActivity } from '@/features/detail/pull';
import { PullLead } from '@/features/detail/pull-lead';
import { pullNotice, viewStatus } from '@/features/detail/pull-notice';
import { pullProof } from '@/features/detail/pull-proof';
import { PullPanel } from '@/features/detail/pull-view';
import { setLanguage } from '@/lib/locale';
import type {
  Detail,
  Judgment,
  PostReason,
  PullComment,
  PullFeed,
  PullReview,
  StandingCode,
  Task,
} from '@/lib/types';

const head = 'feedc0de'.repeat(5);
const previous = 'beadfeed'.repeat(5);
const pull = 'https://github.com/example/shop/pull/7';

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
  summary: 'Looks fine',
  seen: [],
  comments: [],
  ci: 'success',
  ...overrides,
});

const post = (id: string, overrides: Partial<PullComment> = {}): PullComment => ({
  id,
  kind: 'comment',
  author: 'octo',
  body: `Text of ${id}`,
  url: `${pull}#issuecomment-1`,
  updated_at: '2026-01-02T03:04:05Z',
  trusted: true,
  ...overrides,
});

const candidate = {
  id: 'v1',
  digest: 'c0ffee00c0ffee00',
  paths: ['src/stock.mjs'],
  added: 1,
  deleted: 1,
  summary: 'Added a lower limit',
};

/** 発行した版のまま開き、レビューと CI が揃った PR。入力は、試験で決めたもの以外をすべて英語にする。 */
const task = (overrides: Partial<Task> = {}): Task => ({
  id: '0123456789abcdef',
  revision: 5,
  state: 'published',
  stage: 'decide',
  input: {
    project: 'sample',
    title: 'Fix the remaining count',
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
  pr_feed: feed(),
  pr_review: review(),
  candidate,
  ...overrides,
});

type Rest = Partial<Omit<Detail, 'task'>>;
const detail = (overrides: Partial<Task> = {}, rest: Rest = {}): Detail => ({
  task: task(overrides),
  history: [],
  actions: ['reconcile', 'revise'],
  decision: { verdict: 'pass' },
  ...rest,
});
const waits = (code: StandingCode): Rest => ({ standing: { group: 'attention', code } });

function inEnglish<T>(work: () => T): T {
  setLanguage('en');
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/** 和文の文字と記号。入力が英語なのに残っていれば、訳し忘れている。 */
const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff01-\uff60]+/;
function assertEnglish(shown: string, name: string): void {
  assert.equal(JAPANESE.exec(shown)?.[0], undefined, `${name}: ${shown}`);
}
/** 文をつなぐところで、空白を忘れていないか。 */
function assertSpaced(shown: string, name: string): void {
  assert.doesNotMatch(shown, /[.!?][A-Z“]| {2}/, name);
}

/** 開いた PR の理由と、それを表す記録。unknown は、この画面が知らない理由でも使う。 */
const open: Readonly<Record<string, Partial<Task>>> = {
  pull_ready: {},
  pull_created: { pr_feed: undefined, pr_review: undefined },
  pull_unreviewed: { pr_review: undefined },
  pull_unconfirmed: { pr_watch_failed: true },
  pull_fix: { pr_review: review({ phase: 'fix' }) },
  pull_attention: { pr_review: review({ phase: 'attention' }) },
  review_incomplete: { pr_review: review({ phase: 'incomplete' }) },
  pull_undrafted: { pr_feed: feed({ draft: false }), pr_review: undefined },
  posts_unconfirmed: { pr_feed: feed({ partial: true }) },
  ci_failed: { pr_feed: feed({ ci: 'failure' }) },
  ci_pending: { pr_feed: feed({ ci: 'pending' }) },
  ci_unknown: { pr_feed: feed({ ci: 'unknown' }) },
  ci_none: { pr_feed: feed({ ci: 'none' }) },
  unknown: {},
};
const opened = Object.entries(open).map(([code, overrides]): [code: string, view: Detail] => [
  code,
  detail(overrides, waits(code as StandingCode)),
]);

const outputs: Task['outputs'] = [
  { ref: 'a@3', kind: 'trial', digest: 'd', title: 'Trial', withdrawn: true, holds: ['note-1'] },
];
const issuing: Partial<Task> = {
  published_url: undefined,
  pr_head: undefined,
  pr_status: undefined,
  pr_feed: undefined,
  pr_review: undefined,
};
const updating: Partial<Task> = { ...issuing, published_url: pull, pr_previous: previous };
const merged = feed({ head: previous, status: 'merged' });
const refused = { code: 'publish', message: 'Permission denied' };
const lost = { code: 'publish_unconfirmed', message: '' };
const publish: Rest = { actions: ['publish'] };
const reconcile: Rest = { actions: ['reconcile'] };
const warned: Rest = { source_warning: 'Check the source' };

/** PR の案内が分かれる、すべての段階。 */
const notices: [name: string, view: Detail][] = [
  ...opened,
  ['修正待ち', detail({ pr_review: review({ phase: 'fix' }), pr_feed: feed({ draft: false }) })],
  ['PR の前', detail({ ...issuing, state: 'running', stage: 'implement', candidate: undefined })],
  ['提案', detail({ ...issuing, state: 'proposal', stage: 'plan' }, { actions: ['approve'] })],
  ['作成待ち', detail({ ...issuing, state: 'ready' }, publish)],
  ['作成の保留', detail({ ...issuing, state: 'ready' }, warned)],
  ['作成の失敗', detail({ ...issuing, state: 'ready', problem: refused }, publish)],
  ['作成中', detail({ ...issuing, state: 'publishing' })],
  ['作成が不明', detail({ ...issuing, state: 'publishing', problem: lost }, reconcile)],
  ['更新の前', detail({ ...updating, state: 'running', stage: 'implement' })],
  ['更新待ち', detail({ ...updating, state: 'ready' }, publish)],
  ['更新の保留', detail({ ...updating, state: 'ready' }, warned)],
  ['更新の失敗', detail({ ...updating, state: 'ready', problem: refused }, publish)],
  ['更新中', detail({ ...updating, state: 'publishing' })],
  ['更新が不明', detail({ ...updating, state: 'publishing', problem: lost }, reconcile)],
  ['前の版がマージ', detail({ ...updating, state: 'ready', pr_feed: merged, problem: refused }, publish)],
  [
    '反映できない',
    detail({ ...updating, state: 'ready', problem: { code: 'previous_merged', message: 'Merged' } }),
  ],
  ['変更された PR', detail({ pr_status: 'changed' })],
  ['閉じた PR', detail({ pr_status: 'closed' })],
  ['マージした PR', detail({ pr_status: 'merged', outputs })],
  ['知らない状態', detail({ pr_status: 'locked' as Task['pr_status'] })],
  ['停止した版', detail({ outputs }, warned)],
  ['停止した版の変更', detail({ outputs, pr_status: 'changed' })],
  ['停止した版の終了', detail({ outputs, pr_status: 'closed' })],
  ['レビュー中', detail({ state: 'running', pr_review: review({ phase: 'observing' }) })],
  ['レビューの片付け', detail({ state: 'cleaning', pr_review: review({ phase: 'incomplete' }) })],
  ['レビューの停止', detail({ state: 'paused', pr_review: review({ phase: 'observing' }) })],
  ['停止した版のレビュー', detail({ state: 'running', outputs, pr_review: review({ phase: 'observing' }) })],
  ['取り消し', detail({ ...updating, state: 'canceled' })],
  ['マージ後の取り消し', detail({ ...updating, state: 'canceled', pr_feed: merged })],
];

test('PR のどの段階の案内も英語で読め、言語を替えても、色分けと示す項目の数は変わらない', () => {
  for (const [name, view] of notices) {
    const read = () => pullNotice(view) ?? assert.fail(name);
    const ja = read();
    // 状況の表は引くたびに今の言語で読むので、英語の間に写しておく。
    const [en, status, code] = inEnglish(
      () => [read(), { ...viewStatus(view) }, openPull(view)?.code] as const,
    );
    for (const shown of [en.title, en.body, en.more, status.label, ...en.facts.flat()]) {
      assertEnglish(shown, name);
      assertSpaced(shown, name);
    }
    assert.ok(en.title && en.body && status.label, name);
    // 操作の欄が後ろに文を続けるので、見出しは終止符で終えない。
    assert.doesNotMatch(en.title, /\.$/, name);
    assert.deepEqual(
      [en.tone, en.ahead, en.facts.length, Boolean(en.more), status.tone, code],
      [ja.tone, ja.ahead, ja.facts.length, Boolean(ja.more), viewStatus(view).tone, openPull(view)?.code],
      name,
    );
  }
});

test('英語でも、マージに進めると書くのは、レビューと CI が揃ったときだけにする', () => {
  const invites = /merge it to complete this task|a person merges the PR/;
  const told = (view: Detail) => {
    const notice = pullNotice(view) ?? assert.fail('案内がない');
    return [notice.title, notice.body, notice.more, ...(pullActivity(view)?.next ?? [])].join('\n');
  };
  inEnglish(() => {
    for (const [name, view] of notices) {
      if (name === 'pull_ready') assert.match(told(view), invites);
      else assert.doesNotMatch(told(view), invites, name);
      // 結果や Approve を、承認や完了に見せない。
      assert.doesNotMatch(
        told(view),
        /ready to merge|safe to merge|has been approved|merges automatically/i,
        name,
      );
    }
    const ready = detail({}, waits('pull_ready'));
    assert.match(told(ready), /Neither is an approval\. .*An Approve alone does not complete it\./);
    assert.match(told(ready), /Sacty does not merge the PR automatically\./);
    // 操作の欄は、案内と同じ見出しを使う。
    assert.equal(footerNote(ready.task, false, ready), pullNotice(ready)?.title);
    // GitHub のレビューにも同じ名前があるので、Sacty の操作だと分かるように書く。
    assert.match(told(ready), /“Request changes” in Sacty/);
    const stopped = pullNotice(detail({ outputs }, warned));
    assert.equal(stopped?.title, 'Do not merge this PR');
    assert.match(
      stopped?.body ?? '',
      /first clear the .*, resume sharing in “Result sharing” .*, and resolve the .*\. Then decide/,
    );
  });
});

test('英語でも、発行した版、前に発行した版、違う先端の記録を取り違えない', () => {
  const lines = (overrides: Partial<Task>) => pullActivity(detail(overrides))?.github ?? [];
  inEnglish(() => {
    assert.match(lines({})[0].text, /same as the issued version, and the PR is still a draft/);
    const old = lines({ pr_previous: previous, pr_feed: feed({ head: previous }) });
    assert.match(old[0].text, /previously issued version\. It does not show the status of the current version/);
    assert.deepEqual([old[1].tone, old[1].text], ['idle', 'This is not a result for the current version.']);
    const gone = lines({ ...updating, state: 'paused', pr_feed: merged });
    assert.match(gone[0].text, /previously issued version, which has been merged/);
    assert.match(lines({ pr_feed: feed({ head: 'other' }) })[0].text, /differs from the issued version/);
    // マージや確認の失敗の後は、当時の結果として示す。
    for (const more of [{ pr_status: 'merged' }, { pr_watch_failed: true }] as const) {
      const activity = pullActivity(detail(more)) ?? assert.fail('記録がない');
      assert.match(activity.record, /^This is the record from the last successful check\. /);
      assert.deepEqual([activity.github[1].label, activity.github[1].tone], ['“Passed” at that time', 'idle']);
      assert.equal(activity.review?.label, '“No findings that need action” at that time');
    }

    const lead = (view: Detail) => {
      const notice = pullNotice(view) ?? assert.fail('案内がない');
      return renderToStaticMarkup(createElement(PullLead, { view, pull: notice, replied: false }));
    };
    assert.match(lead(detail()), /PR #7.*>Issued version <code[^>]*>feedc0de</);
    const revising = lead(detail({ ...updating, state: 'ready' }));
    assert.match(revising, /PR #7.*>Previously issued version <code[^>]*>beadfeed</);
    assert.doesNotMatch(revising, />Issued version/);
  });
});

test('根拠がどの版のものかを、英語でも同じ区別で示す', () => {
  const scope = (overrides: Partial<Task>) =>
    pullProof(detail({ check_notes: ['Note'], ...overrides }))?.scope ?? assert.fail('根拠がない');
  inEnglish(() => {
    assert.equal(scope({}), 'These records are for the issued version.');
    assert.match(scope({ pr_status: 'changed' }), /issued version\. The current head of the PR is a different/);
    assert.match(scope({ ...updating, state: 'ready' }), /not in the PR yet/);
    assert.match(
      scope({ ...updating, state: 'publishing', problem: lost }),
      /not been confirmed to be in the PR/,
    );
  });
});

test('投稿の扱いは、どの理由も英語で読め、色分けは変わらない', () => {
  const reasons = [
    ...['asked', 'crowded', 'edited', 'elsewhere', 'empty', 'failed', 'late', 'outdated'],
    ...['refused', 'seen', 'unasked', 'unreviewed', 'reopened'],
  ] as PostReason[];
  const comments = reasons.map((id) => post(id, { request_changes: true, path: 'src/a.ts', outdated: true }));
  const pending = reasons.map((reason) => ({ id: reason, reason }));
  const view = detail(
    { pr_feed: feed({ comments }), pr_review: review({ comments }) },
    { pull_posts: { received: [{ id: 'late', cut: true, since: 'edited' }], pending, excluded: [] } },
  );
  const rows = () => {
    const activity = pullActivity(view) ?? assert.fail('記録がない');
    return [...activity.pending, ...(activity.review?.posts ?? [])];
  };
  const ja = rows();
  const en = inEnglish(rows);
  assert.equal(en.length, reasons.length + 1);
  for (const row of en)
    for (const shown of [row.label, row.reason, row.title, ...row.facts.flat()]) {
      assertEnglish(shown, row.id);
      assertSpaced(shown, row.id);
    }
  assert.deepEqual(
    en.map(({ body, id, link, tone }) => [id, tone, body, link]),
    ja.map(({ body, id, link, tone }) => [id, tone, body, link]),
  );
});

test('CI の変化は、表示名ではなく結果の値で見分ける', () => {
  const change = (before: string, after: string) =>
    pullActivity(
      detail({
        pr_feed: feed({ ci: after as PullFeed['ci'] }),
        pr_review: review({ ci: before as PullReview['ci'] }),
      }),
    )?.review?.ciChange;
  const checked = () => {
    // 画面が知らない結果は、確認できない結果と同じに扱う。
    assert.equal(change('unknown', 'skipped'), '');
    assert.equal(change('success', 'success'), '');
    assert.notEqual(change('none', 'unknown'), '');
  };
  checked();
  inEnglish(checked);
  assert.equal(
    inEnglish(() => change('pending', 'success')),
    'CI was “Running” when the review started and “Passed” when last fetched.',
  );
});

const nothing = () => undefined;
const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
const render = (element: ReactElement) =>
  renderToStaticMarkup(createElement(NavigationProvider, { value: navigation }, element));

test('英語にしても、投稿、AI の文、検証の値は原文のまま示し、画面の文だけを訳す', () => {
  const originals = {
    author: '山田',
    body: '単位も表示してください。',
    summary: '下限の扱いに問題があります。',
    action: '下限を設けてください。',
    expected: '残数は 0 と出る',
    repair: '下限を 0 にする。',
    input: '在庫 0 で注文',
    note: '登録した版が合いません',
  };
  const judgment: Judgment = {
    verdict: 'change',
    action: originals.action,
    responses: [],
    corrections: [
      { refs: ['scope-1'], basis: 'explicit', source: 'README', example: '-1', expected: originals.expected },
    ],
  };
  const comment = post('late', { author: originals.author, body: originals.body });
  const view = detail(
    {
      check_notes: [originals.note],
      pr_feed: feed({ comments: [comment], partial: true }),
      pr_review: review({
        phase: 'fix',
        ci: 'pending',
        summary: originals.summary,
        repair: originals.repair,
        judgment,
      }),
    },
    {
      ...waits('pull_fix'),
      pull_posts: { received: [], pending: [{ id: 'late', reason: 'late' }], excluded: [] },
      comparisons: [
        {
          check: 1,
          rows: [0, 1, 2, 3].map((index) => ({ input: originals.input, before: '', after: String(index) })),
        },
      ],
    },
  );
  const html = inEnglish(() => render(createElement(PullPanel, { view })));
  let rest = html;
  for (const [name, original] of Object.entries(originals)) {
    assert.ok(html.includes(original), name);
    rest = rest.replaceAll(original, '');
  }
  assertEnglish(rest, 'PR の欄');
  assert.match(html, /1 comment · partial.*1 comment is not in the review details\. Some comments/);
  assert.match(html, /Examples with a different result · 4.*“View all evidence” to see 1 more example\./);
  assert.match(html, /is not treated as an approval of this task or an instruction for it/);

  // 記録された問題の原文も訳さず、その後の案内だけを続ける。
  const message = '権限がありません。';
  const failed = detail({ ...issuing, state: 'ready', problem: { code: 'publish', message } }, publish);
  assert.equal(
    inEnglish(() => pullNotice(failed)?.body),
    `${message} You can retry with “Create draft PR”.`,
  );
});

test('英語の件数は、1 件と複数で書き分ける', () => {
  const comments = Array.from({ length: MAX_POSTS + 2 }, (_, index) => post(`post-${index}`));
  const pending = comments.map(({ id }) => ({ id, reason: 'unreviewed' as const }));
  const view = detail(
    { pr_feed: feed({ comments }) },
    { ...waits('posts_unconfirmed'), pull_posts: { received: [], pending, excluded: [] } },
  );
  const html = inEnglish(() => render(createElement(PullPanel, { view })));
  assert.match(html, new RegExp(`${MAX_POSTS + 2} comments are not in the review details`));
  assert.match(html, /Newest first\. Check 2 more comments on GitHub\./);
  const single = detail({ pr_feed: feed({ comments: [post('one')] }) });
  assert.equal(
    inEnglish(() => pullActivity(single)?.github[2].label),
    '1 comment',
  );
});
