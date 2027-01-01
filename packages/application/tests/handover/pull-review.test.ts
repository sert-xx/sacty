import assert from 'node:assert/strict';
import test from 'node:test';

import type { Problem, Request } from '@sacty/contracts/job';
import type { Correction, Judgment, Observation, Opinion, Signal } from '@sacty/contracts/policy';
import type { PinnedProject, PullComment, PullFeed, PullReview, Task } from '@sacty/contracts/task';
import { observerLenses } from '@sacty/domain/policy';
import { currentJudgment, publishesItself } from '@sacty/domain/task';

import { findEarlier, keyOf } from '../../src/pulls/posts.js';
import { draftHead, draftUrl, stock } from '../decisions/support.js';
import { createHandover, criterion, only, pass, responses } from './support.js';

type Handover = ReturnType<typeof createHandover>;
type Report = Record<'observation', Observation>;

const begun: PullReview = {
  head: draftHead,
  round: 1,
  phase: 'observing',
  summary: '',
  seen: ['line-1'],
  comments: [],
  ci: 'success',
};
const silent: Report = { observation: { summary: '確認しました', signals: [] } };
const defect: Signal = {
  file: 'src/stock.ts',
  line: 1,
  fact: '在庫がないと空欄になる',
  impact: '条件の表示にならない',
  uncertainty: '',
};
const found: Report = { observation: { summary: '表示に誤りがあります', signals: [defect] } };
const correction: Correction = {
  refs: ['acceptance-1'],
  basis: 'explicit',
  source: criterion,
  example: '在庫がないと空欄になる',
  expected: '0 を表示する',
};
const comment: PullComment = {
  id: 'line-1',
  kind: 'line',
  author: 'octo',
  body: '単位も表示してください',
  url: `${draftUrl}#discussion_r1`,
  updated_at: '2026-01-01T00:00:00Z',
  head: draftHead,
  path: 'src/stock.ts',
  line: 1,
  trusted: true,
};
const earlier: PullComment = {
  id: 'request-1',
  kind: 'review',
  author: 'octo',
  body: '前の版の見出しを直してください',
  url: `${draftUrl}#pullrequestreview-1`,
  updated_at: '2026-01-01T00:00:00Z',
  head: 'e'.repeat(40),
  trusted: true,
  request_changes: true,
};

/** What the look before the review has shown. */
function feedOf(comments: PullComment[]): PullFeed {
  return { head: draftHead, status: 'open', draft: true, ci: 'success', comments, partial: false };
}

/** Publishes a verified version, and begins its review like the watcher of the pull request does. */
async function review(
  handover: Handover,
  changes: Partial<PullReview> = {},
  accepted: Partial<Task> = {},
): Promise<{ open: Request[]; published: Task }> {
  const { current, present, reply, start, store } = handover;
  await reply(await present(only(await start({ pr_first: true, ...accepted }), 'implement'), '0\n'), pass());
  await store((next) => {
    next.state = 'published';
    next.published_url = draftUrl;
    next.pr_head = draftHead;
    next.pr_status = 'open';
  });
  const published = await current();
  const open = await store((next) => {
    next.state = 'queued';
    next.stage = 'observe';
    next.pr_review = { ...begun, ...changes };
  });
  return { open, published };
}

/** Lets every perspective report, one after the other. Only the first one can find something. */
async function observeAll({ reply }: Handover, first: Request[], outcome = silent): Promise<Request[]> {
  let open = first;
  for (const lens of observerLenses()) {
    const request = only(open, 'observe');
    assert.equal(request.input.lens, lens);
    open = await reply(request, lens === 'acceptance' ? outcome : silent);
  }
  return open;
}

/** The published version, and everything that people and workers have decided about it. */
const kept = [
  'answers',
  'candidate',
  'check_seal',
  'checked',
  'checks',
  'decisions',
  'guidance',
  'input',
  'outputs',
  'pr_head',
  'pr_status',
  'published_url',
  'repair',
  'reports',
  'reworks',
  'tried',
  'unmet',
] as const satisfies readonly (keyof Task)[];

function basis(task: Task): unknown[] {
  return kept.map((name) => task[name]);
}

/** The review has ended, and the evidence behind the publication is exactly what it was. */
async function ended({ current }: Handover, published: Task): Promise<PullReview> {
  const task = await current();
  assert.deepEqual([task.state, task.stage, task.after], ['published', published.stage, undefined]);
  assert.deepEqual([task.active, task.workspace, task.problem], [undefined, undefined, undefined]);
  assert.equal(task.retries, 0);
  assert.deepEqual(basis(task), basis(published));
  assert.equal(currentJudgment(task)?.verdict, currentJudgment(published)?.verdict);
  assert.ok(task.pr_review !== undefined);
  return task.pr_review;
}

test('each perspective reads the published version on its own, and silence ends the review', async () => {
  // Also where observers may start before the checks have ended.
  const checks = [
    ['npm', 'test'],
    ['npm', 'run', 'lint'],
  ];
  const overlapping: PinnedProject = { ...stock, checks, overlap_observations: true };
  for (const project of [stock, overlapping]) {
    const handover = createHandover(project);
    const { open, published } = await review(handover);
    const { input } = only(open, 'observe');
    assert.deepEqual(input.pull_review, { head: draftHead, ci: 'success', comments: [] });
    assert.deepEqual([input.code_only, input.evidence?.length], [undefined, project.checks.length]);
    assert.ok(input.patch);

    assert.deepEqual(await observeAll(handover, open), []);
    const { phase, reports, judgment, seen, summary } = await ended(handover, published);
    assert.deepEqual([phase, judgment, seen], ['clear', undefined, ['line-1']]);
    assert.deepEqual(Object.keys(reports ?? {}).sort(), observerLenses().sort());
    assert.match(summary, /CI は成功/);
  }
});

test('checks that have not ended are never described as passed', async () => {
  for (const [ci, note] of [
    ['pending', /未確認/],
    ['unknown', /確認できていません/],
    ['none', /CI はありません/],
  ] as const) {
    const handover = createHandover();
    const { open, published } = await review(handover, { ci });
    await observeAll(handover, open);
    const result = await ended(handover, published);
    assert.deepEqual([result.phase, result.ci], ['clear', ci]);
    assert.match(result.summary, note);
  }
});

test('an adopted finding becomes the proposal of a repair, and nothing starts it', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover, { comments: [comment] });
  const request = only(await observeAll(handover, open, found), 'decide');
  const { input } = request;
  // Only the new reports are answered. The earlier decision is there to read.
  assert.deepEqual(Object.keys(input.reports ?? {}).sort(), observerLenses().sort());
  assert.equal(input.prior_decisions?.length, 1);
  assert.deepEqual(input.pull_review?.comments, [
    '行へのコメント · octo · src/stock.ts:1\n単位も表示してください',
  ]);

  const judgment: Judgment = {
    verdict: 'change',
    action: '空欄を 0 に直し、単位は依頼にないため見送ります。',
    responses: [{ ref: 'acceptance-1', use: 'fix', reason: '条件に反する' }],
    corrections: [correction],
  };
  assert.deepEqual(await handover.reply(request, { judgment }), []);
  const result = await ended(handover, published);
  assert.deepEqual([result.phase, result.judgment], ['fix', judgment]);
  assert.equal(result.summary, '空欄を 0 に直し、単位は依頼にないため見送ります');
  assert.match(result.repair ?? '', /^修正 1（acceptance-1） src\/stock\.ts:1\n明示された条件/);
  assert.equal(handover.events.at(-1)?.kind, 'cleaned');
});

test('a ruling is only clear if nothing is left for a person', async () => {
  const cases: [string, Partial<PullReview>, Partial<Judgment>, PullReview['phase'], RegExp][] = [
    ['a dismissed comment', { comments: [comment] }, {}, 'clear', /CI は成功/],
    ['a failed check', { ci: 'failure' }, {}, 'attention', /CI は失敗/],
    ['a cut comment', { comments: [{ ...comment, truncated: true }] }, {}, 'attention', /1 件は、全文を/],
    [
      'requested changes',
      { comments: [{ ...comment, request_changes: true }] },
      {},
      'attention',
      /変更の要求 1 件/,
    ],
    [
      'an open question',
      { comments: [comment] },
      { verdict: 'unsure', action: '単位も必要ですか' },
      'attention',
      /単位も必要/,
    ],
    [
      'a missing check',
      { ci: 'failure' },
      { verdict: 'needs_check', action: '画面の検証が必要です' },
      'attention',
      /画面の検証/,
    ],
  ];
  for (const [name, changes, ruling, phase, summary] of cases) {
    const handover = createHandover();
    const { open, published } = await review(handover, changes);
    const request = only(await observeAll(handover, open), 'decide');
    const judgment: Judgment = { verdict: 'pass', action: '条件を満たします', responses: [], ...ruling };
    await handover.reply(request, { judgment });
    const result = await ended(handover, published);
    assert.deepEqual([result.phase, result.repair], [phase, undefined], name);
    assert.match(result.summary, summary, name);
  }
});

test('a review with an open request of an earlier version ends with a person', async () => {
  const feed = feedOf([comment, earlier]);
  for (const comments of [[], [comment]]) {
    const handover = createHandover();
    const { open, published } = await review(handover, { comments }, { pr_feed: feed });
    let rest = await observeAll(handover, open);
    let ruling: Request | undefined;
    if (comments.length > 0) {
      ruling = only(rest, 'decide');
      assert.equal(JSON.stringify(ruling.input).includes(earlier.body), false);
      const judgment: Judgment = { verdict: 'pass', action: '条件を満たします', responses: [] };
      rest = await handover.reply(ruling, { judgment });
    }
    assert.deepEqual(rest, []);

    const result = await ended(handover, published);
    assert.deepEqual([result.phase, result.comments], ['attention', [earlier]]);
    assert.match(result.summary, /変更の要求が残っています.*CI は成功しています$/);
    const event = handover.events.findLast(({ kind }) => kind === 'pull_review');
    assert.equal(event?.detail, result.summary);
    // The next look has nothing more to ask.
    assert.deepEqual(findEarlier(feed, result), []);

    if (ruling === undefined) continue;
    const record = (await handover.evidenceOf(`pull-review/${ruling.id}`)) as PullReview;
    assert.deepEqual([record.phase, record.summary], [result.phase, result.summary]);
    assert.deepEqual([record.comments, record.seen], [comments, begun.seen]);
  }
});

test('an earlier request that is known or not trusted leaves the review clear', async () => {
  const cases: [string, Partial<PullReview>, PullFeed][] = [
    ['asked about before', { seen: [keyOf(earlier)] }, feedOf([earlier])],
    ['not trusted', {}, feedOf([{ ...earlier, trusted: false }])],
    ['about another head', {}, { ...feedOf([earlier]), head: 'f'.repeat(40) }],
  ];
  for (const [name, changes, feed] of cases) {
    const handover = createHandover();
    const { open, published } = await review(handover, changes, { pr_feed: feed });
    await observeAll(handover, open);
    assert.equal((await ended(handover, published)).phase, 'clear', name);
  }
});

test('a comment is no agreement, and a ruling that relies on it is only repeated once', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover, { comments: [comment] });
  const judgment: Judgment = {
    verdict: 'change',
    action: '単位を足します',
    responses: [],
    corrections: [{ ...correction, refs: [], source: comment.body }],
  };
  const first = only(await observeAll(handover, open), 'decide');
  const second = only(await handover.reply(first, { judgment }), 'decide');
  assert.match(second.input.repair ?? '', /前の応答を受理できませんでした.*引用/);
  assert.deepEqual(await handover.reply(second, { judgment }), []);
  const result = await ended(handover, published);
  assert.deepEqual([result.phase, result.judgment, result.repair], ['incomplete', undefined, undefined]);
});

test('a perspective that fails twice leaves an incomplete review and no further attempt', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover);
  const { runs } = published;
  const second = only(await handover.reply(only(open, 'observe'), silent), 'observe');
  assert.equal(second.input.lens, 'scope');

  const problem: Problem = { code: 'timeout', message: '時間内に終わりませんでした。' };
  const repeated = only(await handover.reply(second, { problem }), 'observe');
  assert.equal(repeated.input.lens, 'scope');
  assert.match(repeated.input.repair ?? '', /時間内に終わりませんでした/);
  assert.deepEqual(await handover.reply(repeated, { problem }), []);

  const result = await ended(handover, published);
  assert.equal(result.phase, 'incomplete');
  assert.match(result.summary, /終えられませんでした.*時間内/);
  assert.deepEqual(Object.keys(result.reports ?? {}), ['acceptance']);
  assert.equal((await handover.current()).runs, runs + 3);
});

test('without a provider that can go on, the review ends and the records keep the reason', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover, {}, { attempts: [] });
  const problem: Problem = { code: 'provider_quota', message: '利用上限に達しました。' };
  assert.deepEqual(await handover.reply(only(open, 'observe'), { problem }), []);
  const { phase, summary } = await ended(handover, published);
  assert.equal(phase, 'incomplete');
  assert.match(summary, /続けられる AI がありません.*書き込める人の新しい投稿.*PR を直接確認してください。$/);
  const { attempts = [] } = await handover.current();
  assert.deepEqual([attempts.at(-1)?.code, attempts.at(-1)?.lens], ['provider_quota', 'acceptance']);
});

test('work that a reviewer cannot do is no unmet work of the published version', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover);
  const item = { feature: '在庫API', reason: '最新の値が必要', done: '', remaining: '現在の在庫数を照会する' };
  assert.deepEqual(await handover.reply(only(open, 'observe'), { unmet: [item] }), []);
  const { phase, summary } = await ended(handover, published);
  assert.equal(phase, 'incomplete');
  assert.match(summary, /「在庫API」現在の在庫数を照会する/);
});

test('a person can stop the review, but not lose sight of the pull request', async () => {
  for (const kind of ['pause', 'cancel'] as const) {
    const handover = createHandover();
    const { published } = await review(handover);
    assert.deepEqual(await handover.act({ kind }), []);
    const { phase, summary } = await ended(handover, published);
    assert.equal(phase, 'incomplete', kind);
    assert.match(summary, /人が PR のレビューを止めました/);
  }
});

test('a version that a person stops during its review reaches no further worker', async () => {
  const handover = createHandover();
  const { open, published } = await review(handover, { comments: [comment] });
  const running = only(open, 'observe');
  assert.deepEqual(await handover.share('stop'), [running]);
  // The answer of the running attempt is kept, but the next perspective never gets the posts.
  assert.deepEqual(await handover.reply(running, silent), []);
  const task = await handover.current();
  assert.deepEqual([task.state, task.active, task.pr_review?.phase], ['published', undefined, 'incomplete']);
  assert.match(task.pr_review?.summary ?? '', /引き継ぎが停止中/);
  assert.deepEqual(Object.keys(task.pr_review?.reports ?? {}), ['acceptance']);
  assert.deepEqual([task.candidate, task.decisions], [published.candidate, published.decisions]);
});

/** Publishes a version whose review leads to an automatic repair. Its author is still at work. */
async function repairing(handover: Handover): Promise<Request> {
  const { open } = await review(handover, {}, { pr_feed: feedOf([]) });
  const judgment: Judgment = {
    verdict: 'change',
    action: '空欄を 0 に直します',
    responses: [{ ref: 'acceptance-1', use: 'fix', reason: '条件に反する' }],
    corrections: [correction],
  };
  await handover.reply(only(await observeAll(handover, open, found), 'decide'), { judgment });
  return only(await handover.consider(), 'implement');
}

/** Takes the repair to its verified result, which nobody has published yet. */
async function complete(handover: Handover, author: Request): Promise<Task> {
  const judge = await handover.present(author, '0 個\n');
  assert.deepEqual(await handover.reply(judge, pass(responses(judge, 'keep'))), []);
  return handover.current();
}

test('a running repair pauses once its published version is stopped, until a person decides', async () => {
  for (const kind of ['resume', 'cancel'] as const) {
    const handover = createHandover();
    await repairing(handover);
    const { runs } = await handover.current();
    assert.deepEqual(await handover.share('stop'), []);
    const held = await handover.current();
    assert.deepEqual([held.state, held.stage, held.active], ['paused', 'implement', undefined]);
    assert.equal(held.runs, runs);
    const stop = handover.events.findLast((event) => event.kind === 'sharing');
    assert.match(stop?.detail ?? '', /自動修正も一時停止.*再開すると.*取り消し/);

    // Only the use of the version is resumed, not the work.
    if (kind === 'cancel') assert.deepEqual(await handover.share('resume'), []);
    const open = await handover.act({ kind });
    if (kind === 'cancel') {
      assert.deepEqual([open, (await handover.current()).state], [[], 'canceled']);
      continue;
    }
    const done = await complete(handover, only(open, 'implement'));
    assert.deepEqual([done.state, done.pr_previous, publishesItself(done)], ['ready', draftHead, true]);
    assert.deepEqual(
      done.outputs?.map(({ withdrawn }) => withdrawn),
      [true, undefined],
    );
  }
});

test('a verified repair of a stopped or rejected version is only published by a person', async () => {
  const stops: [name: string, stop: (handover: Handover) => Promise<Request[]>][] = [
    ['stop', async (handover) => handover.share('stop', (await handover.current()).outputs?.[0].ref)],
    ['reject', (handover) => handover.annotate('decision-1', 'reject')],
  ];
  for (const [name, stop] of stops) {
    const handover = createHandover();
    assert.equal(publishesItself(await complete(handover, await repairing(handover))), true, name);
    await stop(handover);
    const held = await handover.current();
    assert.deepEqual([held.state, held.problem?.code], ['ready', 'publish'], name);
    assert.equal(publishesItself(held), false, name);
    assert.match(handover.events.at(-1)?.detail ?? '', /自動では PR に反映しません/, name);

    await handover.act({ kind: 'publish' });
    const { problem, state } = await handover.current();
    assert.deepEqual([state, problem], ['published', undefined], name);
  }
});

test('a stop during the removal after a verified repair leaves the publication to a person', async () => {
  const handover = createHandover();
  const judge = await handover.present(await repairing(handover), '0 個\n');
  const { active } = await handover.current();
  assert.ok(active);
  await handover.reply(judge, pass(responses(judge, 'keep')));
  // As after a lost connection: the verdict is stored, and the removal waits for its next attempt.
  await handover.store((next) => {
    next.state = 'cleaning';
    next.after = 'ready';
    next.active = { ...active, faults: 1, not_before: Number.MAX_SAFE_INTEGER };
  });
  await handover.share('stop', (await handover.current()).outputs?.[0].ref);
  const waiting = await handover.current();
  assert.deepEqual([waiting.state, waiting.after, waiting.problem?.code], ['cleaning', 'ready', 'publish']);

  await handover.store((next) => {
    delete next.active?.not_before;
  });
  assert.equal(handover.events.at(-1)?.kind, 'cleaned');
  const held = await handover.current();
  assert.deepEqual([held.state, held.active, held.problem?.code], ['ready', undefined, 'publish']);
  assert.equal(publishesItself(held), false);

  await handover.act({ kind: 'publish' });
  const { problem, state } = await handover.current();
  assert.deepEqual([state, problem], ['published', undefined]);
});

test('the revision of a person goes on, whichever earlier version is stopped', async () => {
  const handover = createHandover();
  await complete(handover, await repairing(handover));
  await handover.act({ kind: 'publish' });
  const author = only(await handover.act({ kind: 'revise', note: '単位を先に表示する' }), 'implement');
  const { outputs = [] } = await handover.current();
  assert.equal(outputs.length, 2);
  for (const { ref } of outputs) assert.deepEqual(await handover.share('stop', ref), [author], ref);
  assert.equal((await handover.current()).state, 'running');
});

test('the pull request of a rejected version can still be looked up, but not revised', async () => {
  const handover = createHandover();
  const { act, annotate, current, present, reply, start, store } = handover;
  await reply(await present(only(await start({ pr_first: true }), 'implement'), '0\n'), pass());
  await store((next) => {
    Object.assign(next, { state: 'published', published_url: draftUrl, pr_head: draftHead });
    next.pr_status = 'closed';
  });
  await annotate('decision-1', 'reject');
  const rejected = await current();
  assert.deepEqual(rejected.outputs?.at(-1)?.holds, ['decision-1']);

  await act({ kind: 'reconcile' });
  const seen = await current();
  assert.deepEqual([seen.state, seen.pr_status, seen.outputs], ['published', 'open', rejected.outputs]);
  assert.match(handover.events.at(-1)?.detail ?? '', /マージしないでください/);
  await assert.rejects(act({ kind: 'revise', note: '単位も表示する' }), { code: 'action' });
});

test('a withdrawn permission and another commit end the review before anything runs', async () => {
  const withdrawn = createHandover();
  const first = await review(withdrawn);
  withdrawn.config.projects = {};
  // The attempt still waits for its answer, so only another step notices it.
  assert.deepEqual(await withdrawn.store(() => {}), []);
  assert.match((await ended(withdrawn, first.published)).summary, /許可されていません/);

  const moved = createHandover();
  const { open, published } = await review(moved, { head: 'e'.repeat(40) });
  assert.deepEqual(open, []);
  assert.equal((await ended(moved, published)).phase, 'incomplete');
  assert.equal((await moved.current()).runs, published.runs);
});

test('without an orchestrator, the opinions are advice and never a repair', async () => {
  const agents = { implement: 'lead', review: 'lead' };
  const opinion = (changes: Partial<Opinion> = {}): { opinion: Opinion } => ({
    opinion: { verdict: 'pass', summary: '確認しました', findings: [], ...changes },
  });
  const must = opinion({
    verdict: 'change',
    findings: [
      { severity: 'must', criterion: 1, file: 'src/stock.ts', line: 1, detail: '空欄', evidence: '条件1' },
    ],
  });
  type Outcome = [phase: PullReview['phase'], summary: RegExp, posts?: PullComment[]];
  const cases: [string, Partial<PullReview>, { opinion: Opinion }, ...Outcome][] = [
    ['no finding', {}, opinion(), 'clear', /合格/],
    ['an earlier request', {}, opinion(), 'attention', /変更の要求が残っています.*合格/, [earlier]],
    ['a finding', {}, must, 'attention', /必須の指摘が 1 件/],
    ['a question', {}, opinion({ verdict: 'unsure' }), 'attention', /保留した観点は acceptance/],
    ['a comment', { comments: [comment] }, opinion(), 'attention', /コメント 1 件/],
    ['a failed check', { ci: 'failure' }, opinion(), 'attention', /CI は失敗/],
  ];
  for (const [name, changes, first, phase, summary, posts = []] of cases) {
    const handover = createHandover();
    const { current, reply, start, store, verify } = handover;
    const author = only(await start({ pr_first: true, agent_names: agents }), 'implement');
    const edited = { summary: '表示を直しました', changes: { 'src/stock.ts': { data: 'MAo=' } } };
    const [reviewer] = await verify(only(await reply(author, edited), 'verify'));
    await reply(reviewer, opinion());
    const published = await current();
    let open = await store((next) => {
      next.state = 'queued';
      next.pr_head = draftHead;
      next.pr_feed = feedOf(posts);
      next.pr_review = { ...begun, ...changes };
    });
    for (const lens of observerLenses()) {
      const request = only(open, 'review');
      assert.equal(request.input.lens, lens);
      open = await reply(request, lens === 'acceptance' ? first : opinion());
    }
    assert.deepEqual(open, [], name);
    const task = await current();
    const { opinions = {}, repair, ...result } = task.pr_review ?? assert.fail(name);
    assert.deepEqual([task.state, task.stage, result.phase], ['published', 'review', phase], name);
    assert.match(result.summary, summary, name);
    assert.deepEqual([Object.keys(opinions).sort(), repair], [observerLenses().sort(), undefined], name);
    assert.deepEqual([task.reviews, task.reworks], [published.reviews, published.reworks], name);
  }
});
