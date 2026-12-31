import assert from 'node:assert/strict';
import test from 'node:test';

import { DamagedTaskError } from '@sacty/contracts/store';
import type { State, StandingGroup, Task, TaskPosition, TaskRow } from '@sacty/contracts/task';

import { listOlder, listRows } from '../src/records/rows.js';
import type { Dependencies } from '../src/service.js';
import { newTask } from './support.js';

/** The row of a single task, together with what a client receives. */
async function rowOf(changes: Partial<Task>): Promise<{ row: TaskRow; json: string }> {
  const task: Task = { ...newTask({ id: 'a' }), revision: 1, created: 0, updated: 0, ...changes };
  const rows = listRows({
    tasks: { get: async () => ({ task, key: 'a', input_hash: 'a' }) } as unknown as Dependencies['tasks'],
    store: { revisions: async () => [{ id: 'a', revision: 1 }] } as unknown as Dependencies['store'],
    now: () => 0,
  });
  const [row] = await rows(1);
  assert.ok('title' in row);
  return { row, json: JSON.stringify(row) };
}

const problem = { code: 'publish', message: '公開先の設定を確認してください' };

test('a row tells how far a change that is decided on GitHub has come, without the reason', async () => {
  const failed = await rowOf({ state: 'ready', stage: 'decide', pr_first: true, problem });
  assert.deepEqual([failed.row.pr_first, failed.row.problem], [true, { code: 'publish' }]);
  assert.doesNotMatch(failed.json, /公開先の設定/);

  for (const pr_status of ['open', 'closed', 'changed', 'merged'] as const) {
    const published = await rowOf({ state: 'published', pr_first: true, pr_head: 'c0ffee1', pr_status });
    assert.equal(published.row.pr_status, pr_status);
    assert.doesNotMatch(published.json, /c0ffee1/);
  }
  const unseen = await rowOf({ state: 'published', pr_first: true });
  assert.ok(!('pr_status' in unseen.row) && !('problem' in unseen.row));
});

test('a row only tells of an update once another version is confirmed in the pull request', async () => {
  const updated: Partial<Task> = {
    state: 'published',
    pr_first: true,
    pr_head: 'c0ffee2',
    pr_previous: 'c0ffee1',
    pr_status: 'open',
  };
  const { row, json } = await rowOf(updated);
  assert.equal(row.pr_updated, true);
  assert.doesNotMatch(json, /c0ffee/);

  const others: Record<string, Partial<Task>> = {
    'the first version': { pr_previous: undefined },
    'the same content again': { pr_head: 'c0ffee1' },
    'a revision in progress': { state: 'running', pr_head: undefined, pr_status: undefined },
    'a commit that is not confirmed': { pr_head: undefined, pr_status: 'changed' },
    'an approval here': { pr_first: undefined },
  };
  for (const [name, changes] of Object.entries(others)) {
    assert.ok(!('pr_updated' in (await rowOf({ ...updated, ...changes })).row), name);
  }
});

test('the older tasks tell of an update as well', async () => {
  const changes: Partial<Task> = { state: 'published', pr_first: true, pr_head: 'b2', pr_previous: 'a1' };
  const task: Task = { ...newTask({ id: 'a' }), revision: 1, created: 0, updated: 0, ...changes };
  const older = listOlder({
    tasks: { get: async () => ({ task, key: 'a', input_hash: 'a' }) } as unknown as Dependencies['tasks'],
    store: { positions: async () => [{ id: 'a', updated: 0 }] } as unknown as Dependencies['store'],
    now: () => 0,
  });
  const [row] = (await older(undefined, undefined)).rows;
  assert.ok('title' in row);
  assert.equal(row.pr_updated, true);
});

test('the row of every other task stays as it was', async () => {
  const { row } = await rowOf({ state: 'approved', stage: 'decide', problem });
  for (const field of ['pr_first', 'pr_status', 'pr_updated', 'problem']) assert.ok(!(field in row), field);
});

test('the row of a review quotes neither a post nor what the review says', async () => {
  const { row, json } = await rowOf({
    state: 'published',
    stage: 'decide',
    pr_first: true,
    pr_head: 'c0ffee1',
    pr_status: 'open',
    pr_feed: {
      head: 'c0ffee1',
      status: 'open',
      draft: true,
      ci: 'failure',
      partial: false,
      comments: [
        {
          id: 'comment-1',
          kind: 'comment',
          author: '非公開の投稿者',
          body: '非公開の投稿',
          url: 'https://github.com/example/stock/pull/7#issuecomment-1',
          updated_at: '2026-01-01T00:00:00Z',
          trusted: true,
        },
      ],
    },
    pr_review: {
      head: 'c0ffee1',
      round: 1,
      phase: 'attention',
      summary: '非公開の要点',
      seen: [],
      comments: [],
      ci: 'failure',
    },
  });
  assert.deepEqual(row.standing, { group: 'attention', code: 'ci_failed' });
  assert.doesNotMatch(json, /非公開|c0ffee1/);
});

test('a publication without an outcome is looked at again, because it can be interrupted', async () => {
  let time = 1_000;
  let reads = 0;
  const task: Task = {
    ...newTask({ id: 'a', state: 'publishing', stage: 'decide', action_at: 1_000 }),
    revision: 1,
    created: 0,
    updated: 0,
  };
  const rows = listRows({
    tasks: {
      get: async () => {
        reads += 1;
        return { task, key: 'a', input_hash: 'a' };
      },
    } as unknown as Dependencies['tasks'],
    store: { revisions: async () => [{ id: 'a', revision: 1 }] } as unknown as Dependencies['store'],
    now: () => time,
  });
  const standing = async () => {
    const [row] = await rows(1);
    return 'title' in row ? row.standing : undefined;
  };
  assert.deepEqual(await standing(), { group: 'active', code: 'publishing' });
  time += 180_000;
  assert.deepEqual(await standing(), { group: 'attention', code: 'publish_unconfirmed' });
  assert.equal(reads, 2);
});

/** Tasks from the newest to the oldest, whose times are all the same in pairs. */
function createHistory(states: readonly (State | 'damaged')[]) {
  const total = states.length;
  const reads: string[] = [];
  const entries = states.map((state, index) => ({
    id: `task-${String(total - index).padStart(4, '0')}`,
    updated: 1_000 + Math.floor((total - index) / 2),
    state,
  }));
  const isBehind = (entry: TaskPosition, { updated, id }: TaskPosition): boolean =>
    entry.updated < updated || (entry.updated === updated && entry.id < id);
  const older = listOlder({
    tasks: {
      async get(id: string) {
        reads.push(id);
        const entry = entries.find((known) => known.id === id);
        assert.ok(entry);
        const { state, updated } = entry;
        const place = { id, revision: 1, created: 0, updated };
        if (state === 'damaged') throw new DamagedTaskError({ ...place, state: 'delivered' });
        return { task: { ...newTask({ id, state }), ...place }, key: id, input_hash: id };
      },
    } as unknown as Dependencies['tasks'],
    store: {
      positions: async (limit: number, after?: TaskPosition) =>
        entries
          .filter((entry) => after === undefined || isBehind(entry, after))
          .slice(0, limit)
          .map(({ id, updated }) => ({ updated, id })),
    } as unknown as Dependencies['store'],
    now: () => 0,
  });
  /** Goes on until nothing is left, like a person who asks for more every time. */
  async function collect(group?: StandingGroup, after?: TaskPosition) {
    const parts: string[][] = [];
    for (let place = after; ;) {
      const { next, rows } = await older(place, group);
      parts.push(rows.map(({ id }) => id));
      if (next === undefined) return parts;
      place = next;
    }
  }
  return { collect, entries, older, reads };
}

test('the older tasks come in parts that neither repeat nor leave out one of them', async () => {
  const { collect, entries, older, reads } = createHistory(Array<State>(250).fill('delivered'));
  const parts = await collect();
  assert.deepEqual(
    parts.map((part) => part.length),
    [100, 100, 50],
  );
  assert.deepEqual(
    parts.flat(),
    entries.map(({ id }) => id),
  );
  assert.equal(reads.length, 250);

  const [first] = entries;
  assert.deepEqual((await collect(undefined, first)).flat(), parts.flat().slice(1));
  const last = entries[249];
  assert.deepEqual(await older(last, undefined), { rows: [] });
  // A part that ends exactly with the last task does not promise another one.
  assert.deepEqual((await older(entries[149], undefined)).next, undefined);
});

test('a rare task of a group is found without reading everything in one call', async () => {
  const states = Array<State | 'damaged'>(450).fill('delivered');
  states[230] = 'damaged';
  states[449] = 'proposal';
  const { collect, entries, older, reads } = createHistory(states);

  const first = await older(undefined, 'attention');
  assert.deepEqual(first, { rows: [], next: { updated: entries[199].updated, id: entries[199].id } });
  assert.equal(reads.length, 200);
  // Nobody can tell the group of a damaged task, so it is part of every answer.
  assert.deepEqual(await collect('attention'), [[], [entries[230].id], [entries[449].id]]);
  assert.deepEqual((await collect('closed')).flat(), [entries[230].id]);
});

test('an interrupted search reads nothing more', async () => {
  const { older, reads } = createHistory(['delivered', 'delivered']);
  await assert.rejects(older(undefined, undefined, AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(reads, []);
});

test('a long search gives way to other work, which can interrupt it', async () => {
  // This store answers at once, like the local one.
  const { older, reads } = createHistory(Array<State>(200).fill('delivered'));
  const controller = new AbortController();
  const others: number[] = [];
  const work = (): void => {
    others.push(reads.length);
    if (others.length === 5) controller.abort();
    else setImmediate(work);
  };
  setImmediate(work);
  await assert.rejects(older(undefined, 'attention', controller.signal), { name: 'AbortError' });
  assert.equal(others.length, 5);
  assert.ok(reads.length > 0 && reads.length < 10, `${reads.length}`);
});
