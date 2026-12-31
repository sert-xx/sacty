import assert from 'node:assert/strict';
import test from 'node:test';

import { DamagedTaskError, StoreError, type TaskRecord } from '@sacty/contracts/store';
import type { PullFeed, Task } from '@sacty/contracts/task';

import { ApplicationError } from '../../src/errors.js';
import { createRounds, isWatched } from '../../src/pulls/rounds.js';
import { newTask } from '../support.js';

const { signal } = new AbortController();
const seconds = 1_000;
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  published_url: 'https://github.com/example/stock/pull/1',
  pr_status: 'open',
};
const head = 'c'.repeat(40);
/** A revision whose verification has failed. The pull request still has the version before. */
const stopped: Partial<Task> = {
  pr_first: true,
  state: 'blocked',
  published_url: published.published_url,
  pr_status: undefined,
  pr_previous: head,
};

/** A journal whose tasks a test changes directly, and a clock that only a test moves. */
function createPlace(untilIdle: boolean) {
  const stored = new Map<string, Task>();
  const scanned: (string | undefined)[] = [];
  const looks: string[] = [];
  let saves = 0;
  const place = {
    time: 1_000_000,
    looks,
    scanned,
    watch: async (_id: string): Promise<void> => {},
    put(id: string, changes: Partial<Task> = {}): void {
      saves += 1;
      const revision = (stored.get(id)?.revision ?? 0) + 1;
      stored.set(id, { ...newTask({ id }), ...published, created: 1, updated: saves, ...changes, revision });
    },
    /** Looks at the next one, if one is due. */
    async turn(idle = false): Promise<string | undefined> {
      const id = await rounds.next(idle, signal);
      if (id !== undefined) await rounds.look(id, signal);
      return id;
    },
  };
  const record = (task: Task): TaskRecord => {
    const { id, state, revision, created, updated } = task;
    return { id, key: id, input_hash: 'hash', state, revision, body: task, created, updated };
  };
  const rounds = createRounds(
    {
      store: {
        async revisions(limit) {
          const latest = [...stored.values()].toSorted((a, b) => b.updated - a.updated).slice(0, limit);
          return latest.map(({ id, revision }) => ({ id, revision }));
        },
        async scan(after, limit, state) {
          scanned.push(state);
          const found = [...stored.values()]
            .filter((task) => task.id > after && task.state === state)
            .toSorted((a, b) => (a.id < b.id ? -1 : 1));
          return structuredClone(found.slice(0, limit).map(record));
        },
      },
      tasks: {
        async get(id) {
          const task = stored.get(id);
          assert.ok(task);
          return { task, key: id, input_hash: 'hash' };
        },
      },
    },
    (id) => {
      looks.push(id);
      return place.watch(id);
    },
    untilIdle,
    () => place.time,
  );
  return Object.assign(place, { rounds });
}

test('only a published change whose merge is still open is watched', () => {
  const task: Task = { ...newTask(), ...published, revision: 1, created: 1, updated: 1 };
  assert.equal(isWatched(task), true);
  for (const status of ['closed', 'changed', undefined] as const) {
    assert.equal(isWatched({ ...task, pr_status: status }), true, status);
  }
  const others: Partial<Task>[] = [
    { pr_status: 'merged' },
    { pr_first: undefined },
    { published_url: undefined },
    { state: 'publishing' },
    { state: 'queued' },
  ];
  for (const changes of others)
    assert.equal(isWatched({ ...task, ...changes }), false, JSON.stringify(changes));
});

test('a revision is watched while it waits for a person, until the merge before it is known', () => {
  const task: Task = { ...newTask(), ...stopped, revision: 1, created: 1, updated: 1 };
  const problem = { code: 'publish', message: '公開できませんでした' };
  const feed: PullFeed = { head, status: 'merged', draft: false, ci: 'none', comments: [], partial: false };
  const waiting: Partial<Task>[] = [
    {},
    { state: 'paused' },
    { state: 'ready', problem },
    { state: 'publishing', problem },
    // What was read last belongs to a version before that one.
    { pr_feed: { ...feed, head: 'd'.repeat(40) } },
  ];
  for (const changes of waiting)
    assert.equal(isWatched({ ...task, ...changes }), true, JSON.stringify(changes));

  const others: Partial<Task>[] = [
    // These go on by themselves, and the publication compares the pull request.
    { state: 'queued' },
    { state: 'running' },
    { state: 'cleaning' },
    { state: 'ready' },
    { state: 'publishing' },
    { state: 'canceled' },
    { pr_first: undefined },
    { pr_previous: undefined },
    { published_url: undefined },
    { pr_feed: feed },
    { state: 'ready', problem: { ...problem, code: 'previous_merged' } },
  ];
  for (const changes of others)
    assert.equal(isWatched({ ...task, ...changes }), false, JSON.stringify(changes));
});

test('a stopped revision is found at the start, and then looked at as rarely as a settled one', async () => {
  const place = createPlace(false);
  const start = place.time;
  place.put('a', stopped);
  const times: number[] = [];
  for (; place.time < start + 640 * seconds; place.time += seconds) {
    if ((await place.turn()) !== undefined) times.push((place.time - start) / seconds);
  }
  assert.deepEqual(times, [0, 600]);

  // A person has gone on with it. Once it has stopped again, nobody waits for the next round.
  place.put('a', { ...stopped, state: 'queued' });
  place.rounds.leave('a');
  place.time += 15 * seconds;
  assert.equal(await place.turn(), undefined);
  place.put('a', { ...stopped, state: 'paused' });
  place.time += 15 * seconds;
  assert.equal(await place.turn(), 'a');
});

test('pull requests are looked at in turn, and settled ones less often', async () => {
  const place = createPlace(false);
  const start = place.time;
  place.put('a');
  place.put('b');
  place.put('c', { pr_status: 'closed' });
  place.put('d', { pr_status: 'merged' });
  place.put('e', { state: 'ready', published_url: undefined, pr_status: undefined });
  const seen: [number, string][] = [];
  for (; place.time < start + 640 * seconds; place.time += seconds) {
    const id = await place.turn();
    if (id !== undefined) seen.push([(place.time - start) / seconds, id]);
  }
  assert.deepEqual(seen.slice(0, 6), [
    [0, 'a'],
    [10, 'b'],
    [20, 'c'],
    [45, 'a'],
    [55, 'b'],
    [90, 'a'],
  ]);
  assert.deepEqual(
    seen.filter(([, id]) => id === 'c').map(([at]) => at),
    [20, 620],
  );
  assert.ok(seen.every(([at], i) => i === 0 || at - seen[i - 1][0] >= 10));
  // The bodies are only read once, and only in the states that can be watched.
  assert.deepEqual([...new Set(place.scanned)], ['published', 'ready', 'blocked', 'paused', 'publishing']);
  assert.ok(place.scanned.filter((state) => state === 'published').length <= 2);
});

test('a task that somebody publishes, revises or settles later is noticed', async () => {
  const place = createPlace(false);
  assert.equal(await place.turn(), undefined);
  place.put('a');
  place.time += 14 * seconds;
  assert.equal(await place.turn(), undefined);
  place.time += seconds;
  assert.equal(await place.turn(), 'a');

  // It was closed. Once a person has seen that it is open again, the short wait applies.
  place.put('a', { pr_status: 'closed' });
  place.time += 45 * seconds;
  assert.equal(await place.turn(), 'a');
  place.put('a');
  place.time += 15 * seconds;
  assert.equal(await place.turn(), undefined);
  place.time += 45 * seconds;
  assert.equal(await place.turn(), 'a');

  place.put('a', { pr_status: 'merged' });
  place.time += 3_600 * seconds;
  assert.equal(await place.turn(), undefined);
});

test('a task is noticed behind more changes than one list can show', async () => {
  for (const untilIdle of [false, true]) {
    const place = createPlace(untilIdle);
    assert.equal(await place.turn(true), undefined);
    const { length: first } = place.scanned;
    place.put('a');
    for (let i = 0; i < 200; i += 1) place.put(`other-${i}`, { state: 'queued' });
    place.time += 15 * seconds;
    assert.equal(await place.turn(true), 'a', String(untilIdle));

    // All of them are only read again if the list may have cut something off.
    const { length: again } = place.scanned;
    assert.ok(again > first);
    place.put('other-0', { state: 'queued' });
    place.time += 15 * seconds;
    assert.equal(await place.turn(true), undefined);
    assert.equal(place.scanned.length, again);
  }
});

test('failures are repeated more and more rarely, until a look succeeds again', async () => {
  const place = createPlace(false);
  place.put('a');
  const failures = [
    new ApplicationError('external'),
    new DOMException('期限を超えました', 'TimeoutError'),
    new TypeError('synthetic'),
    new StoreError('too_large'),
    new ApplicationError('scope'),
    new ApplicationError('external'),
  ];
  place.watch = async (id) => {
    const failure = failures.shift();
    if (failure === undefined) return;
    // The note about a failure is a change as well, and must not lead to an earlier look.
    place.put(id, { pr_watch_failed: true });
    throw failure;
  };
  const start = place.time;
  const times: number[] = [];
  for (; place.time < start + 4_000 * seconds; place.time += 5 * seconds) {
    if ((await place.turn()) !== undefined) times.push((place.time - start) / seconds);
  }
  const waits = times.slice(1).map((time, i) => time - times[i]);
  assert.deepEqual(waits.slice(0, 8), [90, 180, 360, 720, 900, 900, 45, 45]);
});

test('a person who was faster is no failure, and a damaged task is left alone', async () => {
  const place = createPlace(false);
  place.put('a');
  place.watch = async () => {
    throw new StoreError('conflict');
  };
  for (const wait of [0, 45, 45]) {
    place.time += wait * seconds;
    assert.equal(await place.turn(), 'a');
  }
  place.watch = async (id) => {
    throw new DamagedTaskError({ id, state: 'published', revision: 1, created: 1, updated: 1 });
  };
  place.time += 45 * seconds;
  assert.equal(await place.turn(), 'a');
  place.time += 3_600 * seconds;
  assert.equal(await place.turn(), undefined);
});

test('a failure of the store and an interruption are not kept to one pull request', async () => {
  for (const code of ['database', 'lease'] as const) {
    const place = createPlace(false);
    place.put('a');
    place.watch = async () => {
      throw new StoreError(code);
    };
    await assert.rejects(place.turn(), { code });
  }

  const stopped = createPlace(false);
  stopped.put('a');
  const controller = new AbortController();
  stopped.watch = async () => {
    controller.abort();
    throw new ApplicationError('external');
  };
  assert.equal(await stopped.rounds.next(false, controller.signal), 'a');
  await assert.rejects(stopped.rounds.look('a', controller.signal), { name: 'AbortError' });
});

test('until idle, each one is looked at once, whatever comes of it', async () => {
  const place = createPlace(true);
  place.put('a');
  place.put('b');
  place.put('c', { pr_status: 'closed' });
  place.watch = async (id) => {
    // What a look stores itself is no reason for another one, and neither is a failure.
    place.put(id);
    if (id !== 'a') throw new ApplicationError('external');
  };
  assert.deepEqual([await place.turn(), await place.turn(true), await place.turn(true)], ['a', 'b', 'c']);
  place.time += 3_600 * seconds;
  assert.equal(await place.turn(true), undefined);
  assert.deepEqual(place.looks, ['a', 'b', 'c']);
});

test('until idle, a task is looked at again once steps have gone on with it', async () => {
  const place = createPlace(true);
  place.put('a');
  assert.equal(await place.turn(), 'a');
  place.put('a', { state: 'queued' });
  place.rounds.leave('a');
  assert.equal(await place.turn(true), undefined);

  place.put('a');
  // While steps remain, nothing new is searched for.
  assert.equal(await place.turn(false), undefined);
  assert.equal(await place.turn(true), 'a');
  assert.equal(await place.turn(true), undefined);
});
