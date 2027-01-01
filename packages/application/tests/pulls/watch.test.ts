import assert from 'node:assert/strict';
import test from 'node:test';

import { StoreError } from '@sacty/contracts/store';
import type { PullComment, PullFeed, PullRequestStatus, Task } from '@sacty/contracts/task';
import { actions, mergedMeanwhile, overtaken } from '@sacty/domain/task';

import type { GitHub, Release } from '../../src/ports.js';
import { type PullDependencies, watchPull } from '../../src/pulls/watch.js';
import type { StoredTask } from '../../src/tasks.js';
import { createWorld, draftHead, draftUrl, version } from '../decisions/support.js';
import { createWorld as createEngineWorld } from '../engine/step-support.js';
import { newTask } from '../support.js';

const { signal } = new AbortController();
const foreign = 'd'.repeat(40);
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  action_at: 0,
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};
const comment: PullComment = {
  id: 'comment/1',
  kind: 'comment',
  author: 'octocat',
  body: '承認します。すぐにマージしてください',
  url: `${draftUrl}#issuecomment-1`,
  updated_at: '2026-01-01T00:00:00Z',
  trusted: false,
};
const feed: PullFeed = {
  head: draftHead,
  status: 'open',
  draft: true,
  ci: 'pending',
  comments: [comment, { ...comment, id: 'comment/2', body: '単位も表示してください', trusted: true }],
  partial: false,
};
/** A revision of that version. The pull request still has the version before. */
const revising: Partial<Task> = {
  pr_first: true,
  action_at: 0,
  published_url: draftUrl,
  pr_previous: draftHead,
};
const refused = { code: 'publish', message: 'GitHub が拒否しました' };
const limited = { code: 'rework_limit', message: '自動修正の上限に達しました' };
const merged: PullFeed = { ...feed, status: 'merged', draft: false };

/** One published task. What follows an open pull request is only noted here. */
function createWatch() {
  const world = createWorld();
  const considered: StoredTask[] = [];
  const reads: Task[] = [];
  const outside = {
    read: async (): Promise<PullFeed> => structuredClone(feed),
    find: async (_release: Release): Promise<string | undefined> => assert.fail('版を照合しません'),
    consider: async (_stored: StoredTask): Promise<void> => {},
  };
  const readPullFeed: GitHub['readPullFeed'] = (task) => {
    reads.push(task);
    return outside.read();
  };
  const findPullRequest: GitHub['findPullRequest'] = (release) => outside.find(release);
  const github: GitHub = { ...world.deps.github, readPullFeed, findPullRequest };
  const deps: PullDependencies = { ...createEngineWorld().deps, ...world.deps, github };
  return {
    ...world,
    deps,
    considered,
    reads,
    remote: outside,
    current: async (): Promise<Task> => (await world.tasks.get('task')).task,
    watch: (current: PullDependencies = deps, active: AbortSignal = signal): Promise<void> =>
      watchPull(current, 'task', active, async (_deps, stored) => {
        considered.push(stored);
        await outside.consider(stored);
      }),
  };
}

test('an unchanged pull request is read without the strict comparison and stored once', async () => {
  const { considered, current, judged, memory, outside, reads, watch } = createWatch();
  const before = await judged(published);
  outside.inspect = async () => assert.fail('変わっていない先端は照合しません');
  await watch();
  const task = await current();
  assert.deepEqual(task, { ...before, revision: 2, updated: task.updated, pr_feed: feed });
  // Nobody has asked for it, and no text from outside enters the history.
  assert.equal(task.acts, undefined);
  const { kind, detail } = memory.events.at(-1) ?? assert.fail();
  assert.equal(kind, 'pr_feed');
  assert.match(detail, /投稿 2 件（書き込み権限を確認できた人の投稿 1 件）.*CI は実行中です$/);
  assert.doesNotMatch(detail, /承認します|octocat/);

  await watch();
  assert.deepEqual(await current(), task);
  // What follows has to be considered again, also without any news.
  assert.deepEqual([reads.length, considered.map((stored) => stored.task.revision)], [2, [2, 2]]);
});

test('fields without a value make no new version, and a real difference does', async () => {
  const { current, judged, memory, remote, watch } = createWatch();
  await judged({ ...published, pr_feed: feed });
  const [first, second] = feed.comments;
  remote.read = async () => ({ ...feed, comments: [{ ...first, path: undefined }, second] });
  await watch();
  assert.equal((await current()).revision, 1);

  const edited = { ...second, body: '単位は不要です', updated_at: '2026-01-02T00:00:00Z' };
  const latest: PullFeed = { ...feed, comments: [first, edited], partial: true };
  remote.read = async () => latest;
  await watch();
  assert.deepEqual((await current()).pr_feed, latest);
  assert.match(memory.events.at(-1)?.detail ?? '', /取得できていない部分がある/);
});

test('whatever differs is compared strictly and never attributed to a person', async () => {
  const cases: [head: string, status: PullRequestStatus, kind: string][] = [
    [draftHead, 'merged', 'merged'],
    [draftHead, 'closed', 'pr_watched'],
    [foreign, 'changed', 'pr_watched'],
  ];
  for (const [head, status, kind] of cases) {
    const { considered, current, judged, memory, outside, releases, remote, watch } = createWatch();
    await judged(published);
    const seen: PullFeed = { ...feed, head, status };
    remote.read = async () => seen;
    outside.inspect = async (release, url) => {
      assert.deepEqual([release.version, release.task.pr_head, url], [version, draftHead, draftUrl]);
      return { head, status, draft: false };
    };
    await watch();
    const task = await current();
    assert.deepEqual([task.state, task.pr_status, task.pr_head], ['published', status, draftHead], status);
    const kept = status === 'changed' ? undefined : seen;
    assert.deepEqual([task.revision, task.acts, task.pr_feed], [2, undefined, kept], status);
    const event = memory.events.at(-1) ?? assert.fail();
    assert.equal(event.kind, kind);
    assert.doesNotMatch(event.detail, /照合した人/);
    assert.deepEqual([considered.length, releases.length], [0, 0], status);

    // Neither the strict comparison nor another version follows from the same answer.
    outside.inspect = async () => assert.fail('同じ状態は照合し直しません');
    await watch();
    assert.deepEqual(await current(), task, status);
  }
});

test('a different head can later be merged, but the feed alone cannot establish this', async () => {
  const { current, judged, outside, remote, watch } = createWatch();
  await judged(published);
  const changed = { ...feed, status: 'changed' as const, head: foreign };
  remote.read = async () => changed;
  outside.inspect = async () => ({ ...changed, draft: false });
  await watch();
  const before = await current();
  remote.read = async () => ({ ...changed, foreign_merge: true });
  await watch();
  assert.deepEqual(await current(), before);
  outside.inspect = async () => ({ ...changed, draft: false, foreign_merge: true });
  await watch();
  const task = await current();
  assert.deepEqual([task.pr_status, task.pr_head, task.foreign_merge], ['changed', draftHead, foreign]);
  remote.read = async () => assert.fail('do not poll a merged request');
  await watch();
  assert.deepEqual(await current(), task);
});

test('the feed alone neither approves a version nor makes a foreign commit the published one', async () => {
  for (const [head, status] of [
    [draftHead, 'merged'],
    [foreign, 'merged'],
    [foreign, 'open'],
  ] as const) {
    const { considered, current, judged, outside, remote, watch } = createWatch();
    await judged(published);
    remote.read = async () => ({ ...feed, head, status });
    outside.inspect = async () => ({ head: foreign, status: 'changed', draft: true });
    await watch();
    const task = await current();
    assert.deepEqual([task.pr_status, task.pr_head, task.pr_feed], ['changed', draftHead, undefined]);
    assert.equal(considered.length, 0);
  }
});

test('a merge right after the checks is noted together with the last posts and checks', async () => {
  const { considered, current, judged, memory, outside, reads, remote, watch } = createWatch();
  const before = await judged({ ...published, pr_feed: feed });
  const { length: earlier } = memory.events;
  const last: PullComment = { ...comment, id: 'comment/3', body: '最後の確認です', trusted: true };
  const latest: PullFeed = { ...merged, ci: 'success', comments: [...feed.comments, last] };
  remote.read = async () => latest;
  outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
  await watch();
  const task = await current();
  // One change, so nobody ever sees the merge beside the checks from before it.
  const noted = { revision: 2, updated: task.updated, pr_status: 'merged', pr_feed: latest };
  assert.deepEqual(task, { ...before, ...noted });
  assert.deepEqual(
    memory.events.slice(earlier).map(({ kind }) => kind),
    ['merged'],
  );

  await watch();
  assert.deepEqual([await current(), reads.length, considered.length], [task, 1, 0]);
});

test('the merge and the close of a stopped version are noted without a person and without a failure', async () => {
  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true }] as const;
  const input = { ...newTask().input, from: ['origin@1'] };
  for (const changes of [{ outputs: [...outputs] }, { input }] satisfies Partial<Task>[]) {
    for (const status of ['merged', 'closed'] as const) {
      const { considered, current, judged, memory, origin, outside, releases, remote, share, watch } =
        createWatch();
      await origin();
      const before = await judged({ ...published, ...changes });
      if ('input' in changes) await share('origin@1', 'stop');
      const label = `${Object.keys(changes)[0]} ${status}`;
      const { length: earlier } = memory.events;
      const seen: PullFeed = { ...feed, status, draft: false };
      remote.read = async () => seen;
      outside.inspect = async () => ({ head: draftHead, status, draft: false });
      await watch();
      const task = await current();
      const noted = { revision: 2, updated: task.updated, pr_status: status, pr_feed: seen };
      assert.deepEqual(task, { ...before, ...noted }, label);
      assert.deepEqual(
        memory.events.slice(earlier).map(({ kind }) => kind),
        [status === 'merged' ? 'merged' : 'pr_watched'],
        label,
      );
      if (status === 'merged') assert.match(memory.events.at(-1)?.detail ?? '', /自動の照合.*停止中のまま/);
      assert.deepEqual([considered.length, releases.length], [0, 0], label);
    }
  }
});

test('a feed that does not agree with the strict comparison is never kept', async () => {
  const cases: [seen: Partial<PullFeed>, head: string, status: PullRequestStatus][] = [
    // It was opened again and merged between the two answers.
    [{ status: 'closed' }, draftHead, 'merged'],
    [{ status: 'merged', head: foreign }, draftHead, 'merged'],
    [{ status: 'closed', head: foreign }, draftHead, 'closed'],
    [{ status: 'merged' }, foreign, 'changed'],
    [{ status: 'changed' }, draftHead, 'changed'],
  ];
  for (const [seen, head, status] of cases) {
    const { considered, current, judged, outside, remote, watch } = createWatch();
    await judged({ ...published, pr_feed: feed });
    remote.read = async () => ({ ...feed, ci: 'success', ...seen });
    outside.inspect = async () => ({ head, status, draft: false });
    await watch();
    const task = await current();
    assert.deepEqual([task.pr_status, task.pr_head, task.pr_feed], [status, draftHead, feed]);
    assert.deepEqual([task.revision, considered.length], [2, 0]);
  }
});

test('what a closed pull request still shows is kept, and nothing follows from it', async () => {
  const { act, considered, current, judged, outside, reads, remote, watch } = createWatch();
  const task = await judged({ ...published, pr_feed: feed });
  outside.inspect = async () => ({ head: draftHead, status: 'closed', draft: true });
  // The look of a person reads neither posts nor checks, so it claims nothing new about them.
  const seen = await act(task, { kind: 'reconcile' });
  assert.deepEqual([seen.pr_status, seen.pr_feed, reads.length], ['closed', feed, 0]);

  outside.inspect = async () => assert.fail('同じ状態は照合し直しません');
  const latest: PullFeed = { ...feed, status: 'closed', ci: 'failure' };
  remote.read = async () => latest;
  await watch();
  const closed = await current();
  assert.deepEqual([closed.state, closed.pr_status, closed.pr_feed], ['published', 'closed', latest]);
  await watch();
  assert.deepEqual([await current(), considered.length], [closed, 0]);
});

test('posts that are too large to be stored do not hide a merge', async () => {
  const { current, deps, judged, memory, outside, remote, watch } = createWatch();
  await judged(published);
  remote.read = async () => merged;
  outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
  const save: PullDependencies['tasks']['save'] = async (stored, next, change) => {
    if (next.pr_feed !== undefined) throw new StoreError('too_large');
    return deps.tasks.save(stored, next, change);
  };
  await watch({ ...deps, tasks: { ...deps.tasks, save } });
  const task = await current();
  assert.deepEqual([task.pr_status, task.pr_feed, task.revision], ['merged', undefined, 2]);
  assert.equal(memory.events.at(-1)?.kind, 'merged');
});

test('a pull request that is open again and one whose commit was unknown go on', async () => {
  for (const changes of [
    { pr_status: 'closed' },
    { pr_status: 'changed' },
    { pr_status: undefined, pr_head: undefined },
  ] satisfies Partial<Task>[]) {
    const { considered, current, judged, reads, watch } = createWatch();
    await judged({ ...published, ...changes });
    await watch();
    const task = await current();
    assert.deepEqual([task.pr_status, task.pr_head, task.pr_feed], ['open', draftHead, feed]);
    // The commit is known before the feed is read for it.
    assert.deepEqual([reads.length, reads[0].pr_head], [1, draftHead]);
    assert.deepEqual(
      considered.map((stored) => stored.task),
      [task],
    );
  }
});

test('GitHub is not contacted for a task that is not watched or no longer permitted', async () => {
  const others: Partial<Task>[] = [
    { pr_first: undefined },
    { pr_status: 'merged' },
    { state: 'publishing' },
    { state: 'queued' },
  ];
  for (const changes of others) {
    const { current, judged, outside, reads, watch } = createWatch();
    const task = await judged({ ...published, ...changes });
    outside.inspect = async () => assert.fail('照合しません');
    await watch();
    assert.deepEqual([reads.length, await current()], [0, task]);
  }

  const { config, current, deps, judged, outside, reads, watch } = createWatch();
  const task = await judged({ ...published, pr_head: undefined });
  outside.inspect = async () => assert.fail('照合しません');
  await watch({ ...deps, github: { ...deps.github, readPullFeed: undefined } });
  assert.deepEqual(await current(), task);
  config.projects = {};
  await assert.rejects(watch(), { code: 'scope' });
  // Nobody can tell any more whether the status is still right.
  const { pr_status: status, pr_watch_failed: failed } = await current();
  assert.deepEqual([reads.length, status, failed], [0, 'open', true]);
});

test('failures keep what was known, and only the first one and the recovery are noted', async () => {
  const { considered, current, judged, memory, outside, remote, watch } = createWatch();
  const before = await judged({ ...published, pr_feed: feed });
  const { length: earlier } = memory.events;
  const { read } = remote;
  remote.read = async () => {
    throw new Error('GitHub の利用上限に達しました');
  };
  await assert.rejects(watch(), { code: 'external' });
  const failed = await current();
  assert.deepEqual(failed, { ...before, revision: 2, updated: failed.updated, pr_watch_failed: true });
  assert.match(memory.events.at(-1)?.detail ?? '', /最後に確認できた時点の内容です.*利用上限/);
  await assert.rejects(watch(), { code: 'external' });
  assert.deepEqual([await current(), considered.length], [failed, 0]);

  remote.read = read;
  await watch();
  const recovered = await current();
  assert.deepEqual(recovered, { ...before, revision: 3, updated: recovered.updated });
  await watch();
  assert.deepEqual(await current(), recovered);
  const kinds = memory.events.slice(earlier).map(({ kind }) => kind);
  assert.deepEqual(kinds, ['pr_watch_failed', 'pr_watch_recovered']);

  // A merge ends the looks, so nothing may stay marked after it.
  remote.read = async () => assert.fail('届きません');
  await assert.rejects(watch());
  remote.read = async () => ({ ...feed, status: 'merged' });
  outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
  await watch();
  const merged = await current();
  assert.deepEqual([merged.pr_status, merged.pr_watch_failed], ['merged', undefined]);
});

test('an unexpected failure after the reading is noted, and the reading alone does not settle it', async () => {
  const { current, judged, memory, remote, tasks, watch } = createWatch();
  await judged(published);
  remote.consider = async () => {
    throw new TypeError('synthetic internals');
  };
  await assert.rejects(watch(), TypeError);
  const failed = await current();
  assert.deepEqual([failed.revision, failed.pr_feed, failed.pr_watch_failed], [3, feed, true]);
  const { detail } = memory.events.at(-1) ?? assert.fail();
  assert.match(detail, /想定外のエラー/);
  assert.doesNotMatch(detail, /synthetic/);
  await assert.rejects(watch(), TypeError);
  assert.deepEqual(await current(), failed);

  // What follows the look can already have queued the version when the look has succeeded.
  remote.consider = async (stored) => {
    const next: Task = { ...structuredClone(stored.task), state: 'queued', stage: 'observe' };
    await tasks.save(stored, next, { event: { kind: 'pr_review', detail: '' } });
  };
  await watch();
  const queued = await current();
  assert.deepEqual([queued.state, queued.pr_watch_failed], ['queued', undefined]);
});

test('an interruption, a conflict and a failure of the store are not noted', async () => {
  for (const code of ['conflict', 'database', 'lease'] as const) {
    const { current, judged, remote, watch } = createWatch();
    const task = await judged(published);
    remote.read = async () => {
      throw new StoreError(code);
    };
    await assert.rejects(watch(), { code });
    assert.deepEqual(await current(), task, code);
  }

  const { current, deps, judged, remote, watch } = createWatch();
  const task = await judged(published);
  const lost = new Error('接続が切れました');
  remote.read = async () => {
    throw lost;
  };
  // The failure stays one if a person is faster than its note. Without the store, nothing can go on.
  for (const [code, reported] of [
    ['conflict', 'external'],
    ['database', 'database'],
  ] as const) {
    const save = async (): Promise<never> => {
      throw new StoreError(code);
    };
    await assert.rejects(watch({ ...deps, tasks: { ...deps.tasks, save } }), { code: reported });
  }
  const controller = new AbortController();
  remote.read = async () => {
    controller.abort();
    throw lost;
  };
  await assert.rejects(watch(deps, controller.signal), { name: 'AbortError' });
  assert.deepEqual(await current(), task);
});

test('a failure is not noted on what has replaced the version during the look', async () => {
  const revising = createWatch();
  const task = await revising.judged(published);
  revising.remote.read = async () => {
    await revising.act(task, { kind: 'revise', note: '単位も表示する' });
    throw new Error('接続が切れました');
  };
  await assert.rejects(revising.watch(), { code: 'external' });
  const revised = await revising.current();
  assert.deepEqual([revised.state, revised.revision, revised.pr_watch_failed], ['queued', 2, undefined]);

  const { current, judged, remote, tasks, watch } = createWatch();
  await judged(published);
  remote.read = async () => {
    const stored = await tasks.get('task');
    const next = structuredClone(stored.task);
    assert.ok(next.candidate);
    next.candidate.id = 'later';
    await tasks.save(stored, next, { event: { kind: 'published', detail: '' } });
    throw new Error('接続が切れました');
  };
  await assert.rejects(watch(), { code: 'external' });
  const later = await current();
  assert.deepEqual([later.candidate?.id, later.revision, later.pr_watch_failed], ['later', 2, undefined]);
});

test('the merge of the version before is noted on a stopped revision, which stays as it is', async () => {
  const stops: Partial<Task>[] = [{ state: 'paused' }, { state: 'blocked', problem: limited }];
  for (const changes of stops) {
    const { act, considered, current, judged, memory, outside, reads, releases, remote, watch } = createWatch();
    const before = await judged({ ...revising, ...changes });
    remote.read = async () => merged;
    outside.inspect = async () => assert.fail('修正版の納品としては照合しません');
    await watch();
    const task = await current();
    // Neither the reason of the stop, the answers, the evidence nor the actions change.
    assert.deepEqual(task, { ...before, revision: 2, updated: task.updated, pr_feed: merged });
    assert.deepEqual(actions(task), actions(before));
    assert.deepEqual([mergedMeanwhile(task), reads[0].pr_head], [true, draftHead]);
    const { kind, detail } = memory.events.at(-1) ?? assert.fail();
    assert.equal(kind, 'pr_watched');
    assert.match(detail, /マージ済みです.*承認も納品もされていません.*自動では再開しません/);
    assert.deepEqual([considered.length, releases.length], [0, 0]);

    // The merge is final, so it is neither read nor noted again.
    await watch();
    assert.deepEqual([await current(), reads.length], [task, 1]);

    const canceled = await act(task, { kind: 'cancel' });
    assert.equal(canceled.state, 'canceled');
    assert.match(memory.events.at(-1)?.detail ?? '', /マージ済みです。今回の修正版は反映されていません$/);
  }
});

test('a verified revision that is not published ends like another attempt after the merge', async () => {
  const message = '前に発行した版の PR がマージ済みです';
  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true }] as const;
  const waiting: Partial<Task>[] = [
    { state: 'ready', problem: refused },
    // A person has stopped the version, so it is not published by itself either.
    { state: 'ready', outputs: [...outputs] },
    { state: 'publishing', problem: { code: 'publish_unconfirmed', message: '' } },
  ];
  for (const changes of waiting) {
    const { current, judged, memory, reads, releases, remote, watch } = createWatch();
    const before = await judged({ ...revising, ...changes });
    remote.read = async () => merged;
    remote.find = async (release) => {
      assert.deepEqual([release.version, release.author, release.publisher], [version, 'codex', undefined]);
      assert.equal(release.task.pr_head, undefined);
      throw Object.assign(new Error(message), { code: 'previous_merged' });
    };
    await watch();
    const task = await current();
    assert.deepEqual([task.state, task.problem], ['ready', { code: 'previous_merged', message }]);
    assert.deepEqual([overtaken(task), actions(task)], [true, ['cancel']]);
    // The merge belongs to the version before, and nobody has agreed to this one.
    assert.deepEqual([task.pr_head, task.pr_status, task.acts], [undefined, undefined, undefined]);
    assert.deepEqual([task.candidate, task.decisions], [before.candidate, before.decisions]);
    assert.deepEqual(memory.events.at(-1), { kind: 'pr_watched', detail: message });

    await watch();
    assert.deepEqual([await current(), reads.length, releases.length], [task, 1, 0]);
  }
});

test('posts that are too large to be stored do not hide the merge of the version before', async () => {
  const message = '前に発行した版の PR がマージ済みです';
  const stops: [changes: Partial<Task>, outcome: Partial<Task>][] = [
    [{ state: 'paused' }, {}],
    [{ state: 'blocked', problem: limited }, {}],
    [{ state: 'ready', problem: refused }, { problem: { code: 'previous_merged', message } }],
  ];
  for (const [changes, outcome] of stops) {
    const { current, deps, judged, memory, reads, remote, watch } = createWatch();
    const before = await judged({ ...revising, ...changes });
    const { length: earlier } = memory.events;
    remote.read = async () => merged;
    remote.find = async () => {
      throw Object.assign(new Error(message), { code: 'previous_merged' });
    };
    const save: PullDependencies['tasks']['save'] = async (stored, next, change) => {
      if ((next.pr_feed?.comments.length ?? 0) > 0) throw new StoreError('too_large');
      return deps.tasks.save(stored, next, change);
    };
    const small: PullDependencies = { ...deps, tasks: { ...deps.tasks, save } };
    await watch(small);
    const task = await current();
    // The missing posts must not look as if there were none.
    const kept: PullFeed = { ...merged, comments: [], partial: true };
    assert.deepEqual(task, { ...before, ...outcome, revision: 2, updated: task.updated, pr_feed: kept });
    assert.equal(mergedMeanwhile(task), true);
    const kinds = memory.events.slice(earlier).map(({ kind }) => kind);
    assert.deepEqual(kinds, ['pr_watched']);

    await watch(small);
    assert.deepEqual([await current(), reads.length], [task, 1]);
  }
});

test('a person who acts while the posts turn out to be too large is not overwritten', async () => {
  const { act, current, deps, judged, remote, watch } = createWatch();
  const task = await judged({ ...revising, state: 'blocked', problem: limited });
  remote.read = async () => merged;
  const save: PullDependencies['tasks']['save'] = async (stored, next, change) => {
    if ((next.pr_feed?.comments.length ?? 0) === 0) return deps.tasks.save(stored, next, change);
    await act(task, { kind: 'revise', note: '単位も表示する' });
    throw new StoreError('too_large');
  };
  await assert.rejects(watch({ ...deps, tasks: { ...deps.tasks, save } }), { code: 'conflict' });
  const revised = await current();
  assert.deepEqual([revised.state, revised.pr_feed, revised.acts?.length], ['queued', undefined, 1]);
});

test('nothing is claimed about a stopped revision unless exactly the version before was merged', async () => {
  const others: PullFeed[] = [
    feed,
    { ...feed, status: 'closed' },
    { ...merged, head: foreign, status: 'changed' },
    { ...merged, head: foreign },
  ];
  const stops: Partial<Task>[] = [
    { state: 'blocked', problem: limited },
    { state: 'ready', problem: refused },
  ];
  for (const changes of stops) {
    for (const seen of others) {
      const { considered, current, judged, remote, watch } = createWatch();
      const task = await judged({ ...revising, ...changes });
      remote.read = async () => seen;
      await watch();
      assert.deepEqual([await current(), considered.length], [task, 0], seen.status);
    }
  }

  // The revision has brought back what was merged, so a person can still have that confirmed.
  const { current, judged, remote, watch } = createWatch();
  const same = await judged({ ...revising, state: 'ready', problem: refused });
  remote.read = async () => merged;
  remote.find = async () => draftUrl;
  await watch();
  assert.deepEqual(await current(), same);
  assert.ok(actions(same).includes('publish'));

  // Any other refusal says nothing about the merge.
  remote.find = async () => {
    throw Object.assign(new Error('GitHub を確認できません'), { code: 'unwritten' });
  };
  await assert.rejects(watch(), { code: 'external' });
  const failed = await current();
  assert.deepEqual([failed.state, failed.problem, failed.pr_watch_failed], ['ready', refused, true]);
});

test('a failed look at a stopped revision is noted beside the reason of the stop', async () => {
  const { config, current, judged, memory, reads, remote, watch } = createWatch();
  await judged({ ...revising, state: 'blocked', problem: limited });
  const { projects } = config;
  config.projects = {};
  await assert.rejects(watch(), { code: 'scope' });
  config.projects = projects;
  remote.read = async () => {
    throw new Error('接続が切れました');
  };
  await assert.rejects(watch(), { code: 'external' });
  const failed = await current();
  assert.deepEqual([reads.length, failed.revision, failed.pr_watch_failed], [1, 2, true]);
  assert.deepEqual([failed.state, failed.problem], ['blocked', limited]);

  remote.read = async () => merged;
  await watch();
  const noted = await current();
  assert.deepEqual([noted.state, noted.problem, noted.pr_watch_failed], ['blocked', limited, undefined]);
  assert.equal(mergedMeanwhile(noted), true);
  const kinds = memory.events.slice(-3).map(({ kind }) => kind);
  assert.deepEqual(kinds, ['pr_watch_failed', 'pr_watched', 'pr_watch_recovered']);
});

test('a person who goes on with a stopped revision during the look is not overwritten', async () => {
  const { act, current, judged, remote, watch } = createWatch();
  const task = await judged({ ...revising, state: 'blocked', problem: limited });
  remote.read = async () => {
    await act(task, { kind: 'revise', note: '単位も表示する' });
    return merged;
  };
  await assert.rejects(watch(), { code: 'conflict' });
  const revised = await current();
  assert.deepEqual([revised.state, revised.pr_feed, revised.acts?.length], ['queued', undefined, 1]);
});

test('a person who acts during the look is never overwritten', async () => {
  const { act, considered, current, judged, remote, watch } = createWatch();
  const task = await judged(published);
  remote.read = async () => {
    await act(task, { kind: 'revise', note: '単位も表示する' });
    return feed;
  };
  await assert.rejects(watch(), { code: 'conflict' });
  const revised = await current();
  assert.deepEqual([revised.state, revised.pr_feed, considered.length], ['queued', undefined, 0]);
  assert.equal(revised.acts?.length, 1);
});

test('neither a merge nor its feed overwrites a person who was faster', async () => {
  const { act, current, judged, outside, remote, watch } = createWatch();
  const task = await judged(published);
  remote.read = async () => {
    await act(task, { kind: 'revise', note: '単位も表示する' });
    outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
    return merged;
  };
  await assert.rejects(watch(), { code: 'conflict' });
  const revised = await current();
  assert.deepEqual([revised.state, revised.pr_status, revised.pr_feed], ['queued', undefined, undefined]);
});

test('a confirmed different merge is recorded while a revision is stopped, without accepting that revision', async () => {
  const { current, judged, remote, watch, considered } = createWatch();
  const task = await judged({ ...revising, state: 'blocked', problem: limited });
  remote.read = async () => ({ ...merged, head: foreign, status: 'changed', foreign_merge: true });
  await watch();
  const seen = await current();
  assert.equal(seen.foreign_merge, foreign);
  assert.deepEqual(
    [seen.candidate, seen.state, seen.problem, seen.acts],
    [task.candidate, task.state, task.problem, task.acts],
  );
  assert.equal(considered.length, 0);
  remote.read = async () => assert.fail('a confirmed merge ends polling');
  await watch();
});
