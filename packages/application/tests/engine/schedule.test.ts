import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { DamagedTaskError, StoreError, type Store, type StoreErrorCode } from '@sacty/contracts/store';

import { type Rounds, work } from '../../src/engine/schedule.js';
import type { Settings } from '../../src/ports.js';
import type { StoredTask } from '../../src/tasks.js';
import { newTask } from '../support.js';
import { configured, unused } from './step-support.js';

type LeaseStore = Pick<Store, 'shared' | 'workset' | 'withLease'>;

/** Tasks that a step removes once they are done. Every active one occupies one attempt. */
function createQueue(concurrency: number, active: string[], queued: string[]) {
  const store: LeaseStore = {
    shared: false,
    workset: async (limit, except = []) => {
      const [started, waiting] = [active, queued].map((ids) => ids.filter((id) => !except.includes(id)));
      return { active: started, queued: waiting.slice(0, limit), used: started.length };
    },
    withLease: (signal, run) => run(signal),
  };
  return {
    active,
    queued,
    store,
    settings: async (): Promise<Settings> => ({ config: configured(concurrency), revision: 0 }),
    tasks: {
      get: async (id: string): Promise<StoredTask> => ({
        task: { ...newTask({ id }), revision: 1, created: 1, updated: 1 },
        key: id,
        input_hash: 'hash',
      }),
    },
    remove(id: string): void {
      for (const list of [active, queued]) {
        if (list.includes(id)) list.splice(list.indexOf(id), 1);
      }
    },
  };
}

const never = (): AbortSignal => new AbortController().signal;

function damage(id: string): DamagedTaskError {
  return new DamagedTaskError({ id, state: 'running', revision: 1, created: 1, updated: 1 });
}

test('existing attempts continue above a lowered limit, and nothing new starts beside them', async () => {
  const queue = createQueue(1, ['a', 'b'], ['c']);
  const launched: [string, number][] = [];
  await work(
    queue,
    async (id, slots) => {
      launched.push([id, slots]);
      if (id === 'c') assert.deepEqual(queue.active, []);
      await pause(5);
      queue.remove(id);
      return 'stored';
    },
    true,
    never(),
  );
  assert.deepEqual(launched, [
    ['a', 0],
    ['b', 0],
    ['c', 1],
  ]);
});

test('waiting tasks get the free slots before early observations', async () => {
  const queue = createQueue(2, ['a'], ['q', 'r']);
  const launched: [string, number][] = [];
  await work(
    queue,
    async (id, slots) => {
      launched.push([id, slots]);
      if (id === 'a' && slots === 0) return 'spare';
      await pause(5);
      queue.remove(id);
      return 'stored';
    },
    true,
    never(),
  );
  assert.deepEqual(launched, [
    ['a', 0],
    ['q', 1],
    ['a', 0],
    ['r', 1],
    ['a', 1],
  ]);
});

test('a slot stays taken until its step has ended, even if the store does not show it yet', async () => {
  const queue = createQueue(2, [], ['a', 'b', 'c', 'd']);
  let current = 0;
  let peak = 0;
  await work(
    queue,
    async (id) => {
      current += 1;
      peak = Math.max(peak, current);
      await pause(5);
      queue.remove(id);
      current -= 1;
      return 'stored';
    },
    true,
    never(),
  );
  assert.equal(peak, 2);
});

test('what the workset leaves out is resumed one after the other, beside the rest', async () => {
  const queue = createQueue(1, ['a'], []);
  const left = ['x', 'y', 'z'];
  const launched: [string, number][] = [];
  const ended: string[] = [];
  let current = 0;
  let peak = 0;
  await work(
    queue,
    async (id, slots) => {
      launched.push([id, slots]);
      if (!left.includes(id)) {
        queue.remove(id);
        return 'stored';
      }
      current += 1;
      peak = Math.max(peak, current);
      await pause(5);
      current -= 1;
      ended.push(id);
      return 'stored';
    },
    true,
    never(),
    async () => left,
  );
  // The attempt does not wait for them, and the work is not idle before the last one has ended.
  assert.deepEqual(launched, [
    ['x', 0],
    ['a', 0],
    ['y', 0],
    ['z', 0],
  ]);
  assert.deepEqual([ended, peak], [left, 1]);
});

const nothingLeft = async (): Promise<string[]> => [];

/** Looks at each of these tasks once. */
function createLooks(due: string[], look: Rounds['look']) {
  const left: string[] = [];
  const rounds: Rounds = {
    next: async () => due.shift(),
    look,
    leave: (id) => void left.push(id),
  };
  return { rounds, left };
}

test('looks go on one after the other beside the steps and take no slot', { timeout: 30_000 }, async () => {
  const queue = createQueue(1, ['a'], ['q']);
  const notes: string[] = [];
  let current = 0;
  let peak = 0;
  const { rounds, left } = createLooks(['x', 'y'], async (id) => {
    current += 1;
    peak = Math.max(peak, current);
    notes.push(`look ${id}`);
    // The only slot is still used while this look has not ended.
    while (!notes.includes('step q')) await pause(1);
    // What it has found can lead to new steps for the same task.
    if (id === 'y') queue.queued.push('y');
    current -= 1;
  });
  const step = async (id: string): Promise<'stored'> => {
    notes.push(`step ${id}`);
    await pause(1);
    queue.remove(id);
    return 'stored';
  };
  await work(queue, step, true, never(), nothingLeft, () => rounds);
  assert.equal(peak, 1);
  assert.deepEqual(notes, ['look x', 'step a', 'step q', 'look y', 'step y']);
  assert.deepEqual(left, ['a', 'q', 'y']);
});

test('a look is ended before the lease is given up, and a failure of the store ends the work', async () => {
  const controller = new AbortController();
  let ended = false;
  const waiting = createLooks(['x'], async (_id, signal) => {
    controller.abort();
    await pause(20);
    ended = true;
    signal.throwIfAborted();
  });
  const queue = createQueue(1, [], []);
  const stopped = work(queue, unused, false, controller.signal, nothingLeft, () => waiting.rounds);
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(ended, true);

  const failing = createLooks(['x'], async () => {
    throw new StoreError('database');
  });
  const failed = work(queue, unused, false, never(), nothingLeft, () => failing.rounds);
  await assert.rejects(failed, { code: 'database' });
});

test('a conflict with a person is left to the next round', async () => {
  const queue = createQueue(1, ['a'], []);
  let rounds = 0;
  await work(
    queue,
    async (id) => {
      rounds += 1;
      if (rounds === 1) throw new StoreError('conflict');
      queue.remove(id);
      return 'stored';
    },
    true,
    never(),
  );
  assert.equal(rounds, 2);
});

test('damaged tasks are tried once and keep neither the slot nor the queue from the others', async () => {
  const queue = createQueue(1, ['started'], ['waiting', 'a', 'b']);
  const { get } = queue.tasks;
  const reads: string[] = [];
  queue.tasks.get = async (id) => {
    reads.push(id);
    if (id === 'waiting') throw damage(id);
    return get(id);
  };
  const launched: string[] = [];
  const working = work(
    queue,
    async (id) => {
      launched.push(id);
      if (id === 'started') throw damage(id);
      await pause(5);
      queue.remove(id);
      return 'stored';
    },
    true,
    never(),
  );
  // Everything else is done, but the damaged ones must not look finished.
  await assert.rejects(working, { code: 'damaged', message: /started/ });
  assert.deepEqual(launched, ['started', 'a', 'b']);
  assert.deepEqual(reads, ['waiting', 'a', 'b']);
  assert.deepEqual([queue.active, queue.queued], [['started'], ['waiting']]);
});

test('the scheduler stays alive beside a damaged task without trying it again', async () => {
  const queue = createQueue(1, ['started'], []);
  const { workset } = queue.store;
  const controller = new AbortController();
  const rounds: number[] = [];
  queue.store.workset = (limit, except) => {
    rounds.push(performance.now());
    if (rounds.length === 4) controller.abort();
    return workset(limit, except);
  };
  let steps = 0;
  const working = work(
    queue,
    async (id) => {
      steps += 1;
      throw damage(id);
    },
    false,
    controller.signal,
  );
  await assert.rejects(working, { name: 'AbortError' });
  assert.equal(steps, 1);
  assert.ok(rounds[3] - rounds[1] > 400);
});

test('only the damage of the task itself is set aside', async () => {
  const codes: StoreErrorCode[] = ['damaged', 'database', 'lease'];
  for (const cause of [damage('other'), ...codes.map((code) => new StoreError(code))]) {
    const failing = createQueue(1, ['a'], []);
    const step = async (): Promise<never> => Promise.reject(cause);
    await assert.rejects(work(failing, step, false, never()), cause);

    const unreadable = createQueue(1, [], ['a']);
    unreadable.tasks.get = step;
    await assert.rejects(work(unreadable, unused, false, never()), cause);
  }
});

test('any other failure interrupts the other steps and waits for them', async () => {
  const queue = createQueue(2, ['a', 'b'], []);
  const cause = new Error('誤り');
  let interrupted = false;
  const working = work(
    queue,
    async (id, _slots, signal) => {
      if (id === 'a') throw cause;
      while (!signal.aborted) await pause(5);
      await pause(20);
      interrupted = true;
      return 'waiting';
    },
    false,
    never(),
  );
  await assert.rejects(working, cause);
  assert.equal(interrupted, true);
});

test('the lease is kept until every step has ended', async () => {
  const queue = createQueue(1, ['a'], []);
  const controller = new AbortController();
  const ended: string[] = [];
  queue.store.withLease = async (signal, run) => {
    try {
      return await run(signal);
    } finally {
      ended.push('lease');
    }
  };
  const working = work(
    queue,
    async (_id, _slots, signal) => {
      controller.abort();
      await pause(20);
      ended.push('step');
      signal.throwIfAborted();
      return 'stored';
    },
    false,
    controller.signal,
  );
  await assert.rejects(working, { name: 'AbortError' });
  assert.deepEqual(ended, ['step', 'lease']);
});

test('unreadable settings stop the work before any step', async () => {
  const queue = createQueue(1, ['a'], []);
  const working = work({ ...queue, settings: unused }, unused, false, never());
  await assert.rejects(working, { code: 'external' });
});

test('a shared store is claimed again two seconds after an outage', async () => {
  for (const code of ['lease', 'database'] satisfies StoreErrorCode[]) {
    const queue = createQueue(1, [], []);
    const controller = new AbortController();
    const claims: number[] = [];
    const store: LeaseStore = {
      ...queue.store,
      shared: true,
      async withLease() {
        claims.push(performance.now());
        if (claims.length === 2) controller.abort();
        throw new StoreError(code);
      },
    };
    await assert.rejects(work({ ...queue, store }, unused, false, controller.signal), { name: 'AbortError' });
    assert.equal(claims.length, 2, code);
    assert.ok(claims[1] - claims[0] > 1_900, code);
  }
});

test('without another host, or to finish the current tasks, the first failure is reported', async () => {
  for (const [shared, untilIdle] of [
    [false, false],
    [true, true],
  ]) {
    const queue = createQueue(1, [], []);
    let claims = 0;
    const store: LeaseStore = {
      ...queue.store,
      shared,
      async withLease() {
        claims += 1;
        throw new StoreError('lease');
      },
    };
    await assert.rejects(work({ ...queue, store }, unused, untilIdle, never()), { code: 'lease' });
    assert.equal(claims, 1);
  }
});
