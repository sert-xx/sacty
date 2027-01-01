import assert from 'node:assert/strict';
import test from 'node:test';

import { maxPullComments } from '@sacty/contracts/job';
import { maxEarlier, type Correction, type Judgment } from '@sacty/contracts/policy';
import type { PullComment, PullFeed, PullReview, Task } from '@sacty/contracts/task';
import { currentJudgment } from '@sacty/domain/task';

import { considerPull } from '../../src/pulls/cycle.js';
import type { PullDependencies } from '../../src/pulls/watch.js';
import { attempt, createWorld, draftHead, draftUrl } from '../decisions/support.js';
import { createWorld as createEngineWorld } from '../engine/step-support.js';
import { newTask } from '../support.js';

const { signal } = new AbortController();
const nextHead = 'e'.repeat(40);
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};
const quiet: PullFeed = {
  head: draftHead,
  status: 'open',
  draft: true,
  ci: 'pending',
  comments: [],
  partial: false,
};
const post: PullComment = {
  id: 'post-1',
  kind: 'comment',
  author: 'dev',
  body: '在庫が負の値になります',
  url: draftUrl,
  updated_at: '2026-01-02T03:04:05Z',
  trusted: true,
};
const later: PullComment = { ...post, id: 'post-2', kind: 'line', head: draftHead, path: 'src/stock.ts' };
/** About the first version, whatever is published by now. */
const earlier: PullComment = {
  ...post,
  id: 'request-1',
  kind: 'review',
  head: draftHead,
  request_changes: true,
};

const correction: Correction = {
  refs: [],
  basis: 'explicit',
  source: '在庫がなければ 0 を表示する',
  example: '在庫が -1 のときに -1 を表示する',
  expected: '0 を表示する',
};
const judgment: Judgment = {
  verdict: 'change',
  action: '負の在庫も 0 と表示する',
  responses: [],
  corrections: [correction],
};
const fix: Partial<PullReview> = {
  phase: 'fix',
  summary: '直す候補があります',
  judgment,
  repair: '負の在庫も 0 と表示する',
};

/** A published task, the looks at its pull request, and the ends of its reviews. */
async function createCycle(changes: Partial<Task> = {}) {
  const world = createWorld();
  const { deps: engine } = createEngineWorld();
  const { object } = world.memory;
  const deps: PullDependencies = { ...engine, ...world.deps, store: { ...engine.store, object } };
  const start = await world.judged({ ...published, ...changes });
  const current = async (): Promise<Task> => (await world.tasks.get('task')).task;

  async function change(edit: (next: Task) => void): Promise<Task> {
    const stored = await world.tasks.get('task');
    const next = structuredClone(stored.task);
    edit(next);
    return (await world.tasks.save(stored, next, { event: { kind: 'test', detail: '' } })).task;
  }

  return {
    ...world,
    start,
    current,
    change,
    /** What the look at a feed leads to. Undefined if nothing was stored. */
    async look(seen: Partial<PullFeed> = {}): Promise<Task | undefined> {
      const { revision } = await change((next) => {
        next.pr_feed = { ...quiet, ...seen };
      });
      await considerPull(deps, await world.tasks.get('task'), signal);
      const task = await current();
      return task.revision === revision ? undefined : task;
    },
    /** Returns to the published version, as the end of a review does. */
    finish(outcome: Partial<PullReview>): Promise<Task> {
      return change((next) => {
        assert.ok(next.pr_review, 'no review has started');
        next.pr_review = { ...next.pr_review, ...outcome };
        next.state = 'published';
        next.stage = 'decide';
      });
    },
  };
}

type Evidence = 'candidate' | 'checks' | 'check_seal' | 'reports' | 'decisions' | 'answers' | 'acts';

/** Neither a review nor the start of a repair may change these, or act in the name of a person. */
function sameEvidence(task: Task | undefined, start: Task): void {
  const names: Evidence[] = ['candidate', 'checks', 'check_seal', 'reports', 'decisions', 'answers', 'acts'];
  for (const name of names) assert.deepEqual(task?.[name], start[name], name);
}

const ids = (task: Task | undefined): string[] => (task?.pr_review?.comments ?? []).map(({ id }) => id);

test('a published version is reviewed once, and no result of its checks starts another review', async () => {
  const cycle = await createCycle();
  const task = await cycle.look();
  const review = { head: draftHead, round: 1, phase: 'observing', summary: '', seen: [], comments: [] };
  assert.deepEqual([task?.state, task?.stage], ['queued', 'observe']);
  assert.deepEqual(task?.pr_review, { ...review, ci: 'pending' });
  assert.deepEqual([task?.pr_head, task?.pr_status], [draftHead, 'open']);
  sameEvidence(task, cycle.start);

  await cycle.finish({ phase: 'clear' });
  for (const ci of ['pending', 'none', 'success', 'unknown'] as const) {
    assert.equal(await cycle.look({ ci }), undefined, ci);
  }
  const failed = await cycle.look({ ci: 'failure' });
  assert.deepEqual([failed?.state, failed?.pr_review?.round], ['published', 1]);
  assert.equal(await cycle.look({ ci: 'failure' }), undefined);
  assert.equal(cycle.releases.length, 0);
});

test('checks that fail after a clear review leave the version to a person, without a round', async () => {
  const cycle = await createCycle();
  await cycle.look({ comments: [post] });
  await cycle.finish({ phase: 'clear', summary: '指摘はありません' });
  const held = await cycle.look({ ci: 'failure', comments: [post] });
  assert.deepEqual([held?.state, held?.pr_feed?.ci, held?.reworks], ['published', 'failure', 0]);
  assert.deepEqual([held?.pr_review?.phase, held?.pr_review?.round], ['attention', 1]);
  assert.match(held?.pr_review?.summary ?? '', /CI の失敗を確認.*指摘はありません$/);
  assert.equal(cycle.memory.events.at(-1)?.kind, 'pr_attention');
  sameEvidence(held, cycle.start);

  // Neither a later success nor a missing report decides for that person.
  for (const ci of ['failure', 'pending', 'success', 'none', 'unknown', 'failure'] as const) {
    assert.equal(await cycle.look({ ci, comments: [post] }), undefined, ci);
  }
  // A request of an earlier version is still asked about, next to the failure.
  const request = { ...earlier, head: nextHead };
  const asked = await cycle.look({ ci: 'failure', comments: [post, request] });
  assert.deepEqual([asked?.state, ids(asked)], ['published', [request.id]]);
  assert.match(asked?.pr_review?.summary ?? '', /変更の要求が残っています.*CI の失敗を確認/);

  // A new post is reviewed in the next round, without those that were settled before.
  const read = await cycle.look({ ci: 'failure', comments: [post, request, later] });
  assert.deepEqual([read?.stage, read?.pr_review?.round, ids(read)], ['observe', 2, [later.id]]);
  await cycle.finish({ phase: 'attention' });

  // Another version is always reviewed, also if its checks have already failed.
  await cycle.change((next) => {
    next.pr_head = 'f'.repeat(40);
  });
  const updated = await cycle.look({ head: 'f'.repeat(40), ci: 'failure' });
  assert.deepEqual([updated?.stage, updated?.pr_review?.round], ['observe', 1]);
  assert.equal(updated?.pr_review?.ci, 'failure');
});

test('checks that fail after any other review neither replace its outcome nor delay its repair', async () => {
  for (const phase of ['attention', 'incomplete'] as const) {
    const cycle = await createCycle();
    await cycle.look({ comments: [post] });
    const { pr_review: before } = await cycle.finish({ phase, summary: '仕様を選んでください' });
    for (const ci of ['failure', 'success', 'none'] as const) {
      assert.equal(await cycle.look({ ci, comments: [post] }), undefined, `${phase} ${ci}`);
    }
    assert.deepEqual((await cycle.current()).pr_review, before, phase);
  }

  // Also once the rounds are used up, because the repair was proposed before.
  for (const round of [1, 3]) {
    const cycle = await createCycle();
    await cycle.look({ comments: [post] });
    await cycle.finish({ ...fix, round });
    const task = await cycle.look({ ci: 'failure', comments: [post] });
    assert.deepEqual([task?.state, task?.stage, task?.repair], ['queued', 'implement', fix.repair]);
    assert.deepEqual([task?.pr_review?.phase, task?.pr_review?.round], ['applied', round]);
    assert.equal(task?.reworks, 1);
  }
});

test('without an orchestrator, the reviewers look at the published version', async () => {
  const agents = { respond: 'lead', plan: 'lead', implement: 'lead' };
  const task = await (await createCycle({ agent_names: agents })).look();
  assert.deepEqual([task?.state, task?.stage], ['queued', 'review']);
});

test('only a post of a trusted person about this version starts another review, and only once', async () => {
  const cycle = await createCycle();
  const ignored: PullComment[] = [
    { ...post, trusted: false },
    { ...post, kind: 'review', head: nextHead },
    { ...later, outdated: true },
    // An approving review without a text says nothing that could be checked.
    { ...post, kind: 'review', head: draftHead, body: ' \n' },
  ];
  assert.deepEqual(ids(await cycle.look({ comments: ignored })), []);
  assert.match(cycle.memory.events.at(-1)?.detail ?? '', /3 件は対象外/);
  await cycle.finish({ phase: 'clear' });
  assert.equal(await cycle.look({ comments: ignored }), undefined);

  const read = await cycle.look({ comments: [...ignored, post] });
  assert.deepEqual([read?.pr_review?.round, read?.pr_review?.comments], [2, [post]]);
  await cycle.finish({ phase: 'clear' });
  assert.equal(await cycle.look({ comments: [post] }), undefined);

  const edited = { ...post, body: '在庫が空欄になります', updated_at: '2026-01-02T04:00:00Z' };
  const again = await cycle.look({ comments: [edited] });
  assert.deepEqual([again?.pr_review?.round, again?.pr_review?.comments], [3, [edited]]);
  await cycle.finish({ phase: 'clear' });

  // Another version starts over, but not with the posts that were handled before.
  await cycle.change((next) => {
    next.pr_previous = draftHead;
    next.pr_head = nextHead;
  });
  const seen = again?.pr_review?.seen;
  const updated = await cycle.look({ head: nextHead, comments: [post, edited] });
  assert.deepEqual([updated?.pr_review?.head, updated?.pr_review?.round], [nextHead, 1]);
  assert.deepEqual([ids(updated), updated?.pr_review?.seen], [[], seen]);
});

test('a request for changes without a text still reaches the review', async () => {
  const cycle = await createCycle();
  const request: PullComment = { ...post, kind: 'review', head: draftHead, body: '', request_changes: true };
  assert.deepEqual((await cycle.look({ comments: [request] }))?.pr_review?.comments, [request]);
});

test('a request for changes of an earlier version goes to a person, and to no worker', async () => {
  const cycle = await createCycle();
  await cycle.look({ comments: [post] });
  await cycle.finish(fix);
  assert.equal((await cycle.look({ comments: [post] }))?.stage, 'implement');

  // Somebody requests changes of the first version while its repair is being made.
  await cycle.change((next) => {
    next.state = 'published';
    next.pr_head = nextHead;
    next.pr_status = 'open';
  });
  const comments = [post, earlier];
  const review = await cycle.look({ head: nextHead, comments });
  assert.deepEqual([review?.stage, ids(review)], ['observe', []]);
  await cycle.finish({ phase: 'clear', summary: '指摘はありません' });
  const asked = await cycle.look({ head: nextHead, comments });
  assert.deepEqual([asked?.state, asked?.pr_review?.phase], ['published', 'attention']);
  assert.deepEqual([ids(asked), asked?.reworks], [[earlier.id], 1]);
  assert.match(asked?.pr_review?.summary ?? '', /変更の要求が残っています.*指摘はありません$/);
  assert.equal(cycle.memory.events.at(-1)?.kind, 'pr_attention');
  assert.equal(await cycle.look({ head: nextHead, comments }), undefined);

  // A further request is news, although the reason stays the same.
  const further = { ...earlier, id: 'request-2' };
  const both = [...comments, further];
  const again = await cycle.look({ head: nextHead, comments: both });
  assert.deepEqual(ids(again), [earlier.id, further.id]);
  assert.equal(again?.pr_review?.summary, asked?.pr_review?.summary);
  assert.equal(await cycle.look({ head: nextHead, comments: both }), undefined);

  // Another round receives neither of them, and its proposal waits for the person too.
  const added = { ...later, head: nextHead };
  const round = await cycle.look({ head: nextHead, comments: [...both, added] });
  assert.deepEqual([round?.pr_review?.round, ids(round)], [2, [added.id]]);
  await cycle.finish(fix);
  const held = await cycle.look({ head: nextHead, comments: [...both, added] });
  assert.deepEqual([held?.state, held?.pr_review?.phase, held?.reworks], ['published', 'attention', 1]);
  assert.deepEqual(ids(held), [added.id, earlier.id, further.id]);
  assert.equal(await cycle.look({ head: nextHead, comments: [...both, added] }), undefined);

  // The person has revised the version since, so nobody is asked about the same ones again.
  const head = 'f'.repeat(40);
  await cycle.change((next) => {
    next.pr_head = head;
  });
  assert.deepEqual(ids(await cycle.look({ head, comments: [...both, added] })), []);
  await cycle.finish({ phase: 'clear' });
  assert.equal(await cycle.look({ head, comments: [...both, added] }), undefined);
});

test('only an open request that no finished review has received is asked about', async () => {
  const outcomes: [phase: PullReview['phase'], asked: boolean][] = [
    ['clear', false],
    ['attention', false],
    ['incomplete', true],
  ];
  for (const [phase, asked] of outcomes) {
    const cycle = await createCycle();
    assert.deepEqual(ids(await cycle.look({ comments: [earlier] })), [earlier.id]);
    await cycle.finish({ phase });
    await cycle.change((next) => {
      next.pr_head = nextHead;
    });
    assert.deepEqual(ids(await cycle.look({ head: nextHead, comments: [earlier] })), [], phase);
    await cycle.finish({ phase: 'clear' });
    const task = await cycle.look({ head: nextHead, comments: [earlier] });
    assert.equal(task?.pr_review?.phase, asked ? 'attention' : undefined, phase);
  }

  const cycle = await createCycle({ pr_head: nextHead });
  await cycle.look({ head: nextHead });
  await cycle.finish({ phase: 'clear' });
  const others: PullComment[] = [
    { ...earlier, trusted: false },
    { ...earlier, request_changes: undefined },
  ];
  assert.equal(await cycle.look({ head: nextHead, comments: others }), undefined);
  // Without its commit, nobody knows which version a request is about.
  const unknown: PullComment = { ...earlier, head: undefined, outdated: true };
  assert.deepEqual(ids(await cycle.look({ head: nextHead, comments: [unknown] })), [earlier.id]);
});

test('an earlier request neither finishes a review nor opens settled posts again', async () => {
  const current = { ...post, head: draftHead };
  const request = { ...earlier, head: nextHead };
  const unfinished = await createCycle();
  await unfinished.look({ comments: [current, request] });
  await unfinished.finish({ phase: 'incomplete', summary: '終えられませんでした' });
  const told = await unfinished.look({ comments: [current, request] });
  assert.deepEqual([told?.pr_review?.phase, ids(told)], ['incomplete', [current.id, request.id]]);
  assert.match(told?.pr_review?.summary ?? '', /変更の要求が残っています.*終えられませんでした$/);
  assert.equal(await unfinished.look({ comments: [current, request] }), undefined);

  const settled = await createCycle();
  await settled.look({ comments: [current, request] });
  await settled.finish({ phase: 'clear' });
  assert.deepEqual(ids(await settled.look({ comments: [current, request] })), [request.id]);
  assert.deepEqual(ids(await settled.look({ comments: [current, request, later] })), [later.id]);
});

test('a proposed repair does not start once a person has ordered a revision', async () => {
  const cycle = await createCycle();
  await cycle.look({ ci: 'unknown' });
  await cycle.finish(fix);
  assert.equal(await cycle.look({ ci: 'unknown' }), undefined);
  await cycle.act(await cycle.current(), { kind: 'revise', note: '今の表示のままにする' });

  // The author leaves the version as it is, so its commit stays the published one.
  await cycle.change((next) => {
    next.state = 'published';
    next.stage = 'decide';
    next.pr_head = draftHead;
    next.pr_status = 'open';
  });
  assert.equal(await cycle.look({ ci: 'success' }), undefined);
  const { pr_review: review, reworks, state } = await cycle.current();
  assert.deepEqual([state, reworks, review?.phase, review?.repair], ['published', 0, 'attention', undefined]);
});

test('nothing starts unless the pull request still is the draft of this version', async () => {
  const cycle = await createCycle();
  const others: Partial<PullFeed>[] = [
    { draft: false },
    { status: 'closed' },
    { status: 'merged' },
    { status: 'changed' },
    { head: nextHead },
  ];
  for (const seen of others) assert.equal(await cycle.look(seen), undefined, JSON.stringify(seen));

  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true }] as const;
  const stopped = await createCycle({ outputs: [...outputs] });
  assert.equal(await stopped.look(), undefined);

  cycle.config.projects = {};
  await assert.rejects(cycle.look(), { code: 'scope' });
  const { state, pr_review: review } = await cycle.current();
  assert.deepEqual([state, review], ['published', undefined]);
});

test('while a source is stopped, neither a review, a repair nor a question follows from a look', async () => {
  const input = { ...newTask().input, from: ['origin@1'] };
  const cycle = await createCycle({ input });
  await cycle.origin();
  await cycle.share('origin@1', 'stop');
  assert.equal(await cycle.look({ comments: [post] }), undefined);
  await cycle.share('origin@1', 'resume');
  assert.equal((await cycle.look({ comments: [post] }))?.stage, 'observe');

  await cycle.finish(fix);
  await cycle.share('origin@1', 'stop');
  cycle.outside.inspect = async () => assert.fail('修正のためには照合しません');
  const request = { ...earlier, head: nextHead };
  for (const comments of [[post], [post, later], [post, request], []]) {
    assert.equal(await cycle.look({ ci: 'failure', comments }), undefined, String(comments.length));
  }
  const { pr_review: review, reworks, state } = await cycle.current();
  assert.deepEqual([state, reworks, review?.phase, review?.round], ['published', 0, 'fix', 1]);

  // The proposal is still there once the person has resumed the source.
  await cycle.share('origin@1', 'resume');
  cycle.outside.inspect = async () => ({ head: draftHead, status: 'open', draft: true });
  assert.equal((await cycle.look({ comments: [post] }))?.stage, 'implement');
});

test('an unfinished review is not repeated by itself, and its posts stay open', async () => {
  const cycle = await createCycle();
  await cycle.look({ comments: [post] });
  await cycle.finish({ phase: 'incomplete' });
  assert.equal(await cycle.look({ comments: [post] }), undefined);
  assert.deepEqual(ids(await cycle.look({ comments: [post, later] })), [post.id, later.id]);

  await cycle.finish({ phase: 'incomplete' });
  await cycle.change((next) => {
    next.pr_head = nextHead;
  });
  // The other post was about a line of the version before.
  assert.deepEqual(ids(await cycle.look({ head: nextHead, comments: [post, later] })), [post.id]);
});

test('a necessary repair continues the same pull request without acting for a person', async () => {
  const cycle = await createCycle();
  await cycle.look({ comments: [post] });
  await cycle.finish(fix);
  const looks: (string | undefined)[] = [];
  cycle.outside.inspect = async ({ task }) => {
    looks.push(task.pr_head);
    return { head: draftHead, status: 'open', draft: true };
  };
  const task = await cycle.look({ comments: [post] });
  assert.ok(task);
  assert.deepEqual([task.state, task.stage, task.repair], ['queued', 'implement', fix.repair]);
  assert.deepEqual([task.reworks, task.pr_review?.phase], [1, 'applied']);
  assert.deepEqual([task.pr_previous, task.published_url], [draftHead, draftUrl]);
  assert.deepEqual(['pr_head' in task, 'pr_status' in task], [false, false]);
  sameEvidence(task, cycle.start);
  assert.deepEqual([task.sent_back, task.guidance, task.renewed], [undefined, undefined, undefined]);
  // It was looked at right before, and nothing was written there.
  assert.deepEqual([looks, cycle.releases.length], [[draftHead], 0]);
  assert.match(cycle.memory.events.at(-1)?.detail ?? '', /自動修正 1\/2/);
});

test('whatever a repair would do next by itself waits once its published version is stopped', async () => {
  const output = { ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み' } as const;
  const timeout = { code: 'timeout', message: '時間内に終わりませんでした' };
  type Position = Pick<Task, 'state' | 'after' | 'problem'>;
  const cases: [name: string, now: Partial<Task>, held: Position][] = [
    ['queued', {}, { state: 'paused' }],
    [
      'between two attempts',
      { state: 'cleaning', after: 'queued', active: attempt },
      { state: 'stopping', after: 'paused' },
    ],
    [
      'about to be ready',
      { state: 'cleaning', after: 'ready', active: attempt },
      { state: 'cleaning', after: 'ready', problem: { code: 'publish', message: '' } },
    ],
    // These wait for a person already, who keeps the reason.
    ['blocked', { state: 'blocked', problem: timeout }, { state: 'blocked', problem: timeout }],
    ['refused', { state: 'ready', problem: timeout }, { state: 'ready', problem: timeout }],
  ];
  for (const [name, now, { after, problem, state }] of cases) {
    const cycle = await createCycle({ outputs: [output] });
    await cycle.look();
    await cycle.finish(fix);
    assert.equal((await cycle.look())?.stage, 'implement', name);
    await cycle.change((next) => {
      Object.assign(next, now);
    });
    const task = await cycle.share(output.ref, 'stop');
    assert.deepEqual([task.state, task.after, task.problem?.code], [state, after, problem?.code], name);
    assert.equal(task.outputs?.[0].withdrawn, true, name);
    assert.equal(cycle.releases.length, 0, name);
  }
});

test('what a repair was started for is kept for later decisions, not for the published one', async () => {
  const cycle = await createCycle();
  await cycle.look();
  await cycle.finish(fix);
  const first = await cycle.look();
  const { basis, source, example, expected } = correction;
  const adopted = { basis, source, example, expected };
  const record = { decisions: 1, digest: cycle.start.candidate?.digest, conditions_revision: 0 };
  assert.deepEqual(first?.pr_repairs, [{ ...record, corrections: [adopted] }]);
  assert.equal(currentJudgment(first ?? cycle.start)?.verdict, 'pass');

  // The review of the next version replaces the one before, and its repair joins the first.
  await cycle.change((next) => {
    next.state = 'published';
    next.pr_head = nextHead;
    next.pr_status = 'open';
  });
  cycle.outside.inspect = async () => ({ head: nextHead, status: 'open', draft: true });
  await cycle.look({ head: nextHead });
  const another = { ...correction, example: '在庫が空のときに空欄を表示する' };
  await cycle.finish({ ...fix, judgment: { ...judgment, corrections: [another] } });
  const second = await cycle.look({ head: nextHead });
  assert.deepEqual([second?.stage, second?.reworks], ['implement', 2]);
  assert.deepEqual(second?.pr_repairs, [
    { ...record, corrections: [adopted] },
    { ...record, corrections: [{ ...adopted, example: another.example }] },
  ]);
});

test('a repair waits for a complete look, the permission and the unchanged draft', async () => {
  const cycle = await createCycle();
  await cycle.look();
  await cycle.finish(fix);
  const incomplete: Partial<PullFeed>[] = [{ partial: true }, { ci: 'unknown' }, { draft: false }];
  for (const seen of incomplete) assert.equal(await cycle.look(seen), undefined, JSON.stringify(seen));

  const { inspect } = cycle.outside;
  const found: Awaited<ReturnType<typeof inspect>>[] = [
    { head: draftHead, status: 'closed', draft: true },
    { head: draftHead, status: 'merged', draft: false },
    { head: nextHead, status: 'changed', draft: true },
    { head: draftHead, status: 'open', draft: false },
  ];
  for (const now of found) {
    cycle.outside.inspect = async () => now;
    await assert.rejects(cycle.look(), { code: 'action' }, now.status);
  }
  cycle.outside.inspect = async () => {
    // A person acts between the look and the start of the repair.
    await cycle.change((next) => {
      next.problem = { code: 'test', message: '' };
    });
    return { head: draftHead, status: 'open', draft: true };
  };
  await assert.rejects(cycle.look(), { code: 'conflict' });

  cycle.outside.inspect = inspect;
  const { projects } = cycle.config;
  cycle.config.projects = {};
  await assert.rejects(cycle.look(), { code: 'scope' });
  const held = await cycle.current();
  assert.deepEqual([held.state, held.pr_review?.phase, held.reworks], ['published', 'fix', 0]);

  cycle.config.projects = projects;
  assert.equal((await cycle.look())?.stage, 'implement');
});

test('a pending repair is judged again if people add a post or take one back', async () => {
  const cycle = await createCycle();
  await cycle.look({ comments: [post] });
  await cycle.finish(fix);
  const both = await cycle.look({ comments: [post, later] });
  assert.deepEqual([both?.stage, both?.pr_review?.round, ids(both)], ['observe', 2, [post.id, later.id]]);

  await cycle.finish(fix);
  // An incomplete look does not prove that a post is gone.
  assert.equal(await cycle.look({ comments: [later], partial: true }), undefined);
  const one = await cycle.look({ comments: [later] });
  assert.deepEqual([one?.pr_review?.round, ids(one)], [3, [later.id]]);

  // The rounds are used up, so neither the repair nor another review starts.
  await cycle.finish(fix);
  const held = await cycle.look({ comments: [] });
  assert.deepEqual([held?.state, held?.pr_review?.phase, held?.reworks], ['published', 'attention', 0]);
  assert.match(held?.pr_review?.summary ?? '', /上限の 3 回.*直す候補があります$/);
  assert.equal(await cycle.look({ comments: [] }), undefined);
});

test('more posts than one review can take are neither lost nor repaired in part', async () => {
  const comments = Array.from({ length: maxPullComments + 1 }, (_, i) => ({ ...post, id: `post-${i}` }));
  const settled = await createCycle();
  assert.equal(ids(await settled.look({ comments })).length, maxPullComments);
  await settled.finish({ phase: 'clear' });
  assert.deepEqual(ids(await settled.look({ comments })), [comments.at(-1)?.id]);

  const open = await createCycle();
  await open.look({ comments });
  await open.finish(fix);
  const held = await open.look({ comments });
  assert.deepEqual([held?.state, held?.pr_review?.phase], ['published', 'attention']);
  assert.match(held?.pr_review?.summary ?? '', /件を超えました/);
  assert.equal(await open.look({ comments }), undefined);
});

test('whatever the automatic repair cannot settle goes back to a person once', async () => {
  const advisory = { respond: 'lead', plan: 'lead', implement: 'lead' };
  const cut = [{ ...post, truncated: true as const }];
  const several = (count: number): Correction[] =>
    Array.from({ length: count }, (_, i) => ({ ...correction, example: `例 ${i + 1}` }));
  const full = { decisions: 1, digest: 'd0', conditions_revision: 0, corrections: several(maxEarlier) };
  type Case = [reason: RegExp, changes: Partial<Task>, outcome: Partial<PullReview>, posts?: PullComment[]];
  const cases: Case[] = [
    [/上限に達しました/, { reworks: 2 }, fix],
    [/無効です/, { max_reworks: 0 }, fix],
    [/具体的に確認できない/, { agent_names: advisory }, fix],
    [/具体的に確認できない/, {}, { ...fix, judgment: { ...judgment, corrections: [] } }],
    [/全文をレビューに渡せていない/, {}, fix, cut],
    [/まとめて確認できる/, {}, { ...fix, judgment: { ...judgment, corrections: several(maxEarlier + 1) } }],
    [/まとめて確認できる/, { pr_repairs: [full] }, fix],
    [/同じ内容に戻りました/, {}, { ...fix, phase: 'applied' }],
  ];
  for (const [reason, changes, outcome, comments = []] of cases) {
    const cycle = await createCycle(changes);
    await cycle.look({ comments });
    const before = await cycle.finish(outcome);
    const held = await cycle.look({ comments });
    assert.deepEqual([held?.state, held?.pr_review?.phase], ['published', 'attention'], reason.source);
    assert.match(held?.pr_review?.summary ?? '', reason);
    assert.deepEqual([held?.reworks, held?.repair, held?.pr_head], [before.reworks, undefined, draftHead]);
    // What the review has found can still be read.
    assert.deepEqual(held?.pr_review?.judgment, outcome.judgment, reason.source);
    assert.equal(await cycle.look({ comments }), undefined, reason.source);
  }
});

test('the same problem is not repaired a second time', async () => {
  const cycle = await createCycle();
  await cycle.look();
  await cycle.finish(fix);
  assert.equal((await cycle.look())?.reworks, 1);

  // The repaired version replaces the first one, and its review finds the problem again.
  await cycle.change((next) => {
    next.state = 'published';
    next.pr_head = nextHead;
    next.pr_status = 'open';
  });
  assert.equal((await cycle.look({ head: nextHead }))?.pr_review?.round, 1);
  const repeated = { ...judgment, corrections: [{ ...correction, refs: ['scope-1'] }] };
  await cycle.finish({ ...fix, judgment: repeated });
  const held = await cycle.look({ head: nextHead });
  assert.deepEqual([held?.state, held?.pr_review?.phase, held?.reworks], ['published', 'attention', 1]);
  assert.match(held?.pr_review?.summary ?? '', /再び見つかりました/);
});
