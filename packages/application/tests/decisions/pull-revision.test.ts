import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import type { PullRequestStatus, PullReview, Task } from '@sacty/contracts/task';
import { actions, publishesItself } from '@sacty/domain/task';

import { publishUnattended } from '../../src/decisions/publication.js';
import { reviewer } from '../support.js';
import { createWorld, draftHead, draftUrl, stock, type World } from './support.js';

const { signal } = new AbortController();
const updatedHead = 'e'.repeat(40);
const revise = { kind: 'revise', note: '単位も表示する' } as const;
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  action_at: 0,
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};
/** Verified again after a revision, but not in the pull request yet. */
const revised: Partial<Task> = {
  pr_first: true,
  state: 'ready',
  action_at: 0,
  published_url: draftUrl,
  pr_previous: draftHead,
};

async function current({ tasks }: World): Promise<Task> {
  return (await tasks.get('task')).task;
}

test('a revision goes on from the published commit, which is looked at right before', async () => {
  const world = createWorld();
  const task = await world.judged(published);
  const looks: [string | undefined, string][] = [];
  world.outside.inspect = async (release, url) => {
    looks.push([release.task.pr_head, url]);
    return { head: draftHead, status: 'open', draft: true };
  };
  const next = await world.act(task, revise, undefined, reviewer);
  assert.deepEqual(looks, [[draftHead, draftUrl]]);
  assert.deepEqual([next.state, next.stage, next.guidance], ['queued', 'implement', revise.note]);
  assert.deepEqual([next.published_url, next.pr_previous], [draftUrl, draftHead]);
  assert.deepEqual(['pr_head' in next, 'pr_status' in next], [false, false]);
  assert.deepEqual([next.candidate, next.base, next.branch], [task.candidate, task.base, task.branch]);
  assert.deepEqual(next.acts, [{ revision: 2, by: reviewer }]);
  assert.equal(world.releases.length, 0);
});

test('a revision withdraws the proposed repair and the failure of the last look', async () => {
  const review: PullReview = {
    head: draftHead,
    round: 1,
    phase: 'fix',
    summary: '負の在庫が表示されます',
    seen: ['key'],
    comments: [],
    ci: 'unknown',
  };
  const proposed: PullReview = { ...review, repair: '負の在庫も 0 と表示する' };
  const world = createWorld();
  const task = await world.judged({ ...published, pr_review: proposed, pr_watch_failed: true });
  const next = await world.act(task, revise);
  const summary = `人が修正を依頼したため、それより前の自動修正の案は使いません。${review.summary}`;
  assert.deepEqual(next.pr_review, { ...review, phase: 'attention', summary });
  assert.equal('pr_watch_failed' in next, false);

  // Without a proposal, the last review stays as it has ended.
  for (const phase of ['clear', 'attention', 'incomplete', 'applied'] as const) {
    const other = createWorld();
    const ended = await other.judged({ ...published, pr_review: { ...review, phase } });
    assert.deepEqual((await other.act(ended, revise)).pr_review, { ...review, phase }, phase);
  }
});

test('nothing is revised unless the pull request still is the published one', async () => {
  const cases: [head: string, status: PullRequestStatus][] = [
    [draftHead, 'closed'],
    [draftHead, 'merged'],
    [draftHead, 'changed'],
    [updatedHead, 'changed'],
    // The adapter compares the commit as well, but this must not depend on it.
    [updatedHead, 'open'],
  ];
  for (const [head, status] of cases) {
    const world = createWorld();
    const task = await world.judged(published);
    for (const draft of [true, false]) {
      world.outside.inspect = async () => ({ head, status, draft });
      const label = `${head[0]} ${status} ${draft}`;
      // To make it a draft again would not help here, so nobody is told to.
      await assert.rejects(world.act(task, revise), { code: 'action', message: /照合して/ }, label);
      assert.deepEqual(await current(world), task, label);
    }
  }

  const world = createWorld();
  const task = await world.judged(published);
  world.outside.inspect = async () => {
    throw new Error('GitHub の操作を確認できません');
  };
  await assert.rejects(world.act(task, revise), { code: 'external' });
  assert.deepEqual(await current(world), task);
});

test('a pull request that is marked as ready takes no revision until it is a draft again', async () => {
  const world = createWorld();
  const task = await world.judged(published);
  const stored = world.memory.events.length;
  world.outside.inspect = async () => ({ head: draftHead, status: 'open', draft: false });
  await assert.rejects(world.act(task, revise), { code: 'action', message: /解除.*下書きに戻して/ });
  assert.deepEqual(await current(world), task);
  // It still waits for its merge, so a look at it is no news.
  assert.deepEqual(await world.act(task, { kind: 'reconcile' }), task);
  assert.deepEqual([world.memory.events.length, world.releases.length], [stored, 0]);

  world.outside.inspect = async () => ({ head: draftHead, status: 'open', draft: true });
  const next = await world.act(task, revise);
  assert.deepEqual([next.state, next.pr_previous, next.published_url], ['queued', draftHead, draftUrl]);
});

test('a revision gets around neither a withdrawn permission nor a stopped version', async () => {
  const world = createWorld();
  const task = await world.judged(published);
  world.outside.inspect = async () => assert.fail('照合の前に拒否します');
  const others: Config['projects'][] = [
    {},
    { stock: { ...stock, github: undefined } },
    { stock: { ...stock, github: 'example/stoc' } },
  ];
  for (const projects of others) {
    world.config.projects = projects;
    await assert.rejects(world.act(task, revise), { code: 'scope', message: /許可されていません/ });
  }
  assert.deepEqual(await current(world), task);

  const other = createWorld();
  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true }] as const;
  const stopped = await other.judged({ ...published, outputs: [...outputs] });
  await assert.rejects(other.act(stopped, revise), { code: 'action' });
  assert.deepEqual(await current(other), stopped);
});

test('a revised version updates the same pull request and can be revised again', async () => {
  const world = createWorld();
  const ready = await world.judged(revised);
  world.outside.inspect = async () => ({ head: updatedHead, status: 'open', draft: true });
  const task = await world.act(ready, { kind: 'publish' });
  const [{ task: sent }] = world.releases;
  assert.deepEqual([sent.state, sent.published_url], ['publishing', draftUrl]);
  assert.deepEqual([sent.pr_previous, sent.pr_head], [draftHead, undefined]);
  assert.deepEqual([task.state, task.pr_status, task.published_url], ['published', 'open', draftUrl]);
  assert.deepEqual([task.pr_previous, task.pr_head], [draftHead, updatedHead]);

  const again = await world.act(task, revise);
  assert.deepEqual([again.pr_previous, again.pr_head], [updatedHead, undefined]);
  assert.equal(again.published_url, draftUrl);
});

test('a revision that GitHub does not take keeps its pull request, also for the next one', async () => {
  const world = createWorld();
  const ready = await world.judged(revised);
  // Somebody has closed it or has added a commit in the meantime. Either can still be undone.
  world.outside.publish = async () => {
    throw Object.assign(new Error('発行した版のドラフトのままではありません'), { code: 'changed' });
  };
  world.outside.inspect = async () => assert.fail('公開できなければ照合しません');
  await publishUnattended(world.deps, ready.id, signal);
  const held = await current(world);
  assert.deepEqual([held.state, held.problem?.code], ['ready', 'publish']);
  assert.deepEqual([held.published_url, held.pr_previous], [draftUrl, draftHead]);
  assert.deepEqual([held.pr_head, held.pr_status, held.acts], [undefined, undefined, undefined]);
  // Only a person repeats it, and nobody can approve it here instead.
  assert.deepEqual([publishesItself(held), actions(held).includes('accept')], [false, false]);

  const next = await world.act(held, revise);
  assert.deepEqual([next.state, next.published_url, next.pr_previous], ['queued', draftUrl, draftHead]);
});

test('after the merge of the version before, a revision is neither published nor revised again', async () => {
  const message = '前に発行した版の PR がマージ済みです';
  const lost = { code: 'publish_unconfirmed', message: '公開できたかを確認できません' };
  // The merge is final, so nobody has to wait for an earlier call that may still be running.
  const found: Partial<Task>[] = [{}, { state: 'publishing', problem: lost, action_at: 999_999 }];
  for (const changes of found) {
    const world = createWorld();
    const task = await world.judged({ ...revised, ...changes });
    world.outside.publish = async () => {
      throw Object.assign(new Error(message), { code: 'previous_merged' });
    };
    world.outside.inspect = async () => assert.fail('公開できなければ照合しません');
    if (task.state === 'ready') await publishUnattended(world.deps, task.id, signal);
    else await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'external', message });

    const held = await current(world);
    assert.deepEqual([held.state, held.problem], ['ready', { code: 'previous_merged', message }]);
    assert.deepEqual([held.published_url, held.pr_previous], [draftUrl, draftHead]);
    // The merge belongs to the version before, so it never counts for this one.
    assert.deepEqual([held.candidate, held.pr_head, held.pr_status], [task.candidate, undefined, undefined]);
    const { events } = world.memory;
    assert.deepEqual([events.at(-1)?.detail, events.some(({ kind }) => kind === 'merged')], [message, false]);

    assert.deepEqual(actions(held), ['cancel']);
    for (const action of [revise, { kind: 'publish' }, { kind: 'reconcile' }, { kind: 'accept' }] as const) {
      await assert.rejects(world.act(held, action), { code: 'action' }, action.kind);
    }
    await publishUnattended(world.deps, held.id, signal);
    assert.deepEqual([await current(world), world.releases.length], [held, 1]);

    const canceled = await world.act(held, { kind: 'cancel' });
    assert.deepEqual([canceled.state, canceled.published_url], ['canceled', draftUrl]);
    assert.match(events.at(-1)?.detail ?? '', /マージ済みです。今回の修正版は反映されていません$/);
  }
});

test('an unknown outcome of a revision is only settled with the same pull request', async () => {
  const world = createWorld();
  const ready = await world.judged(revised);
  world.outside.publish = async () => 'https://github.com/example/stock/pull/2';
  await assert.rejects(world.act(ready, { kind: 'publish' }), { code: 'external', message: /照合/ });
  const lost = await current(world);
  assert.deepEqual([lost.state, lost.published_url, lost.pr_previous], ['publishing', draftUrl, draftHead]);
  assert.deepEqual(actions(lost), ['reconcile']);

  // The earlier call can still be running.
  world.outside.publish = async () => {
    throw Object.assign(new Error('GitHub が拒否しました'), { code: 'refused' });
  };
  const early = { code: 'external', message: /今回の修正は見つかりません.*10 分以上/ };
  await assert.rejects(world.act(lost, { kind: 'reconcile' }), early);

  world.outside.publish = async () => draftUrl;
  world.outside.inspect = async () => ({ head: updatedHead, status: 'open', draft: true });
  const task = await world.act(await current(world), { kind: 'reconcile' });
  assert.deepEqual([task.state, task.problem, task.published_url], ['published', undefined, draftUrl]);
  assert.deepEqual([task.pr_previous, task.pr_head], [draftHead, updatedHead]);
});

test('a canceled revision leaves the pull request as it is and says so', async () => {
  const world = createWorld();
  const revising = await world.act(await world.judged(published), revise);
  const canceled = await world.act(revising, { kind: 'cancel' });
  assert.deepEqual([canceled.state, canceled.published_url], ['canceled', draftUrl]);
  assert.match(world.memory.events.at(-1)?.detail ?? '', /取り消しました。.*PR はそのまま残ります/);
  assert.equal(world.releases.length, 0);
});
