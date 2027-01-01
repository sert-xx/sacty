import { setTimeout as pause } from 'node:timers/promises';

import { DamagedTaskError, isStoreError, type Store } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';

import { callPort } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { Tasks } from '../tasks.js';
import { demand } from './reserve.js';
import { concurrency, type Progress } from './step.js';

// In milliseconds.
const pollingInterval = 250;
const reclaimInterval = 2_000;

type ScheduleDependencies = Pick<Dependencies, 'settings'> & {
  tasks: Pick<Tasks, 'get'>;
  store: Pick<Store, 'shared' | 'workset' | 'withLease'>;
};

/** Advances one task by at most one transition, and publishes it if that comes next. */
type Step = (id: string, slots: number, signal: AbortSignal) => Promise<Progress>;

/** Finds the tasks that need a step although the workset leaves them out, once per lease. */
type FindLeft = (signal: AbortSignal) => Promise<readonly string[]>;

/**
 * What is looked at beside the steps, one after the other. A look occupies no
 * attempt, so it neither takes a slot nor waits for one.
 */
export interface Rounds {
  /** The task to look at now. Undefined if none is due. `idle` tells that no step is left to do. */
  next(idle: boolean, signal: AbortSignal): Promise<string | undefined>;
  /** Rejects only if the whole work cannot go on. */
  look(id: string, signal: AbortSignal): Promise<void>;
  /** The steps go on with this task. What it is afterwards has not been looked at yet. */
  leave(id: string): void;
}

interface Running {
  /** The attempts that the step may add. */
  slots: number;
  /** Never rejects, because the failure can come long before anyone looks at it. */
  ended: Promise<Ended>;
}

interface Ended {
  id: string;
  result: PromiseSettledResult<Progress>;
}

/**
 * The tasks whose content cannot be restored, by ID. Nothing is started, stored
 * or removed for them. They are left out of the workset, because they would
 * otherwise be tried in every round and keep a place in the queue and a slot
 * for ever. Only another start reads them again.
 */
type Damaged = Map<string, DamagedTaskError>;

/**
 * Runs the scheduler while this process holds the lease of the store. Several
 * hosts can share a store. There, it waits until the lease is free and claims
 * it again after an outage, unless it only has to finish the current tasks.
 * Every lease starts its own rounds, because another host may have worked since.
 */
export async function work(
  deps: ScheduleDependencies,
  step: Step,
  untilIdle: boolean,
  signal: AbortSignal,
  findLeft: FindLeft = async () => [],
  startRounds?: () => Rounds,
  collect?: (signal: AbortSignal) => Promise<void>,
  reconcile?: (signal: AbortSignal, damaged: Damaged, idle: boolean) => Promise<boolean>,
): Promise<void> {
  const { store } = deps;
  for (;;) {
    try {
      return await store.withLease(signal, (active) => {
        const run = (stop: AbortSignal) =>
          schedule(deps, step, untilIdle, stop, findLeft, startRounds?.(), reconcile);
        return collect ? withIntake(active, untilIdle, collect, run) : run(active);
      });
    } catch (error) {
      signal.throwIfAborted();
      const passing = isStoreError(error, 'lease') || isStoreError(error, 'database');
      if (!store.shared || untilIdle || !passing) throw error;
    }
    await pause(reclaimInterval, undefined, { signal });
  }
}

/** One scanner per lease. A slow API never consumes a worker slot or holds a task transition. */
async function withIntake(
  lease: AbortSignal,
  once: boolean,
  collect: (signal: AbortSignal) => Promise<void>,
  run: (signal: AbortSignal) => Promise<void>,
) {
  if (once) {
    await collect(lease);
    return run(lease);
  }
  const end = new AbortController();
  const signal = AbortSignal.any([lease, end.signal]);
  const intake = (async () => {
    while (!signal.aborted) {
      await collect(signal);
      await pause(15_000, undefined, { signal });
    }
  })();
  const worker = run(signal);
  try {
    await Promise.race([intake, worker]);
  } finally {
    end.abort();
    await Promise.allSettled([worker, intake]);
  }
}

/**
 * Returns only when the store has nothing left to do and no look is due. Then it
 * rejects instead if a damaged task remains, so that nobody takes that one for
 * finished. Every step and every look has ended before it returns or rejects.
 */
async function schedule(
  { settings, store, tasks }: ScheduleDependencies,
  step: Step,
  untilIdle: boolean,
  signal: AbortSignal,
  findLeft: FindLeft,
  rounds: Rounds | undefined,
  reconcile?: (signal: AbortSignal, damaged: Damaged, idle: boolean) => Promise<boolean>,
): Promise<void> {
  let nextSweep = 0;
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const running = new Map<string, Running>();
  /** The tasks that could use free slots for early observations. */
  const eager = new Set<string>();
  const damaged: Damaged = new Map();
  let looking = false;

  const run = (id: string, slots: number, job: Step): void => {
    const ended = Promise.allSettled([job(id, slots, active)]).then(([result]) => ({ id, result }));
    running.set(id, { slots, ended });
  };
  const launch = (id: string, slots: number): void => {
    rounds?.leave(id);
    run(id, slots, step);
  };
  /** Runs like a step, so that no step of the same task starts before it has ended. */
  const look: Step = async (id, _slots, current) => {
    looking = true;
    try {
      await rounds?.look(id, current);
      return 'stored';
    } finally {
      looking = false;
    }
  };
  /** Undefined if the task is damaged. */
  const read = async (id: string): Promise<Task | undefined> => {
    try {
      return (await tasks.get(id)).task;
    } catch (error) {
      setAside(damaged, id, error);
      return undefined;
    }
  };

  try {
    const left = [...(await findLeft(active))];
    /** The latest one of them that was started. */
    let resumed: string | undefined;
    for (;;) {
      signal.throwIfAborted();
      // One after the other. They occupy no attempt, so no limit applies to them,
      // and any number of them can have been left. The others go on meanwhile.
      if (resumed === undefined || !running.has(resumed)) {
        resumed = left.shift();
        if (resumed !== undefined && !running.has(resumed)) launch(resumed, 0);
      }
      const limit = concurrency(await callPort(() => settings(active), active));
      const { active: started, queued, used } = await store.workset(limit, [...damaged.keys()]);
      const idle = started.length + queued.length + running.size === 0;
      if (rounds !== undefined && !looking) {
        const next = await rounds.next(idle, active);
        if (next !== undefined && !running.has(next)) run(next, 0, look);
      }
      if (reconcile && ((untilIdle && idle && !running.size) || Date.now() >= nextSweep)) {
        nextSweep = Date.now() + 1500;
        if (await reconcile(active, damaged, idle && running.size === 0)) continue;
      }
      if (untilIdle && idle && running.size === 0) {
        const [first] = [...damaged.values()];
        if (first !== undefined) throw first;
        return;
      }

      // The workset may be older than the last save of a step. A grant therefore
      // counts until `nextChange` has seen its step end, never only until the save.
      let free = limit - used;
      for (const { slots } of running.values()) free -= slots;

      // Existing attempts need no slot, even if there are more of them than the limit now allows.
      for (const id of started) {
        if (running.has(id)) continue;
        const slots = eager.delete(id) && queued.length === 0 ? Math.max(0, free) : 0;
        launch(id, slots);
        free -= slots;
      }
      for (const id of queued) {
        if (free <= 0) break;
        if (running.has(id)) continue;
        const task = await read(id);
        if (task === undefined) continue;
        const slots = Math.min(free, demand(task));
        launch(id, slots);
        free -= slots;
      }
      await nextChange(running, eager, damaged);
    }
  } finally {
    stop.abort();
    await Promise.all([...running.values()].map(({ ended }) => ended));
  }
}

/**
 * Waits for a step whose end can make more work possible, but not longer than
 * one polling interval. Rejects if a step has failed, unless only its own task
 * is damaged.
 */
async function nextChange(running: Map<string, Running>, eager: Set<string>, damaged: Damaged): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), pollingInterval);
  });
  try {
    for (;;) {
      const ended = await Promise.race([elapsed, ...[...running.values()].map((task) => task.ended)]);
      if (ended === undefined) return;
      running.delete(ended.id);
      const progress = progressOf(ended, damaged);
      if (progress === 'spare') eager.add(ended.id);
      else if (progress !== 'waiting') return;
    }
  } finally {
    clearTimeout(timer);
  }
}

function progressOf({ id, result }: Ended, damaged: Damaged): Progress {
  if (result.status === 'fulfilled') return result.value;
  // A person was faster. The next round starts from what they have stored.
  if (isStoreError(result.reason, 'conflict')) return 'stored';
  setAside(damaged, id, result.reason);
  return 'idle';
}

/** Throws every other failure again, even the damage of another task. */
function setAside(damaged: Damaged, id: string, error: unknown): void {
  if (!(error instanceof DamagedTaskError) || error.task.id !== id) throw error;
  damaged.set(id, error);
}
