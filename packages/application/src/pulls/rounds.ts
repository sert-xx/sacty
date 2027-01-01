import { DamagedTaskError, isStoreError, type Store } from '@sacty/contracts/store';
import type { State, Task } from '@sacty/contracts/task';
import { mergedMeanwhile, overtaken, publishesItself } from '@sacty/domain/task';

import type { Rounds } from '../engine/schedule.js';
import { readEntry, type Tasks } from '../tasks.js';

interface RoundDependencies {
  tasks: Pick<Tasks, 'get'>;
  store: Pick<Store, 'revisions' | 'scan'>;
}

/** Looks at one pull request and stores what is new. */
type Look = (id: string, signal: AbortSignal) => Promise<void>;

interface Entry {
  /** The wait after a look that has succeeded. */
  interval: number;
  due: number;
  /** In a row. */
  failures: number;
}

// In milliseconds.
const openInterval = 45_000;
/**
 * People can reopen or restore a pull request, but rarely do. A stopped revision can
 * wait for a long time, and must not take the looks from the open pull requests.
 */
const settledInterval = 600_000;
const longestBackoff = 900_000;
/**
 * Between two looks at any pull requests. That makes 360 in an hour, so that even
 * ten calls for each of them stay below the 5,000 that GitHub usually permits.
 * With more pull requests, only the rounds take longer.
 */
const spacing = 10_000;
/** People can publish or revise a task as well, also in another process. */
const discoveryInterval = 15_000;

/** The body of a task can be large, so only a few are held at a time. */
const batch = 50;
/** More tasks than usually change between two discoveries. After even more, all are read again. */
const recent = 200;

/** Every state in which `isWatched` can hold. */
const watchedStates: readonly State[] = ['published', 'ready', 'blocked', 'paused', 'publishing'];

/**
 * Whether GitHub can still show something new about the published version, also while
 * a revision of it has stopped. Nothing takes back a merge.
 */
export function isWatched(task: Task): boolean {
  const { pr_first: first, pr_status: status, published_url: url, state } = task;
  if (task.group_stopped || task.foreign_merge || first !== true || url === undefined) return false;
  if (state === 'published') return status !== 'merged';
  return hasStopped(task) && !mergedMeanwhile(task);
}

/**
 * Whether a revision of a published version waits for a person. People can merge the
 * version before it meanwhile, and nothing else would notice. A revision that is still
 * in progress finds that out when it is published.
 */
function hasStopped(task: Task): boolean {
  const { pr_head: head, pr_previous: previous, problem, state } = task;
  if (head !== undefined || previous === undefined) return false;
  if (state === 'ready') return !publishesItself(task) && !overtaken(task);
  // Without a stored outcome, the publication may still be running.
  if (state === 'publishing') return problem !== undefined;
  return state === 'blocked' || state === 'paused';
}

/**
 * Whether a failed look concerns nothing but its own pull request. A conflict only
 * means that a person was faster, and any other failure of the store concerns all.
 */
export function failsAlone(error: unknown): boolean {
  return !isStoreError(error) || error.code === 'too_large';
}

/**
 * Decides which published pull request is looked at next, during one lease. With
 * `untilIdle`, each one is looked at once, and again only after steps have gone on
 * with its task. Nothing then waits for people or for checks.
 */
export function createRounds(
  { store, tasks }: RoundDependencies,
  watch: Look,
  untilIdle: boolean,
  clock: () => number = () => performance.now(),
): Rounds {
  const entries = new Map<string, Entry>();
  /** The revisions at the last discovery. Undefined before the first one. */
  let known: ReadonlyMap<string, number> | undefined;
  let discovered = 0;
  let looked = Number.NEGATIVE_INFINITY;

  function enter(task: Task): void {
    if (!isWatched(task)) {
      entries.delete(task.id);
      return;
    }
    const interval = intervalOf(task, untilIdle);
    const entry = entries.get(task.id);
    if (entry === undefined) {
      entries.set(task.id, { interval, due: 0, failures: 0 });
      return;
    }
    entry.interval = interval;
    // A failed look is stored as a change too, and that must not shorten the wait after it.
    entry.due = Math.min(entry.due, clock() + waitAfter(entry));
  }

  /** Reads every task in a watched state once, and later only the tasks that have changed. */
  async function discover(signal: AbortSignal): Promise<void> {
    const latest = await store.revisions(recent, true);
    const before = known;
    known = new Map(latest.map(({ id, revision }) => [id, revision]));
    discovered = clock();
    const changed = latest.filter(({ id, revision }) => before?.get(id) !== revision);
    // The latest changes come first. Only an entry without one proves that none is cut off.
    const cut = latest.length >= recent && changed.length === latest.length;
    if (before === undefined || cut) {
      for (const state of watchedStates) await scanAll(state, signal);
      return;
    }
    for (const { id } of changed) {
      signal.throwIfAborted();
      try {
        enter((await tasks.get(id)).task);
      } catch (error) {
        if (!(error instanceof DamagedTaskError)) throw error;
        entries.delete(id);
      }
    }
  }

  async function scanAll(state: State, signal: AbortSignal): Promise<void> {
    for (let after = ''; ;) {
      signal.throwIfAborted();
      const records = await store.scan(after, batch, state);
      const last = records.at(-1);
      if (last === undefined) return;
      for (const task of records.map(readEntry)) {
        if (!('damaged' in task)) enter(task);
      }
      after = last.id;
    }
  }

  return {
    async next(idle, signal) {
      const due = untilIdle ? idle : clock() - discovered >= discoveryInterval;
      if (known === undefined || due) await discover(signal);
      const time = clock();
      if (!untilIdle && time - looked < spacing) return undefined;
      const waiting = [...entries].filter(([, entry]) => entry.due <= time);
      return waiting.toSorted(([, a], [, b]) => a.due - b.due).at(0)?.[0];
    },

    async look(id, signal) {
      const entry = entries.get(id);
      if (entry === undefined) return;
      looked = clock();
      try {
        await watch(id, signal);
        entry.failures = 0;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof DamagedTaskError) {
          entries.delete(id);
          return;
        }
        // A person was faster. The next look starts from what they have stored.
        if (isStoreError(error, 'conflict')) entry.failures = 0;
        // The store is needed for everything else as well.
        else if (!failsAlone(error)) throw error;
        // It must not stop the other tasks. `watchPull` has left the reason with this one.
        else entry.failures += 1;
      }
      entry.due = clock() + waitAfter(entry);
    },

    leave(id) {
      entries.delete(id);
    },
  };
}

function intervalOf({ pr_status: status, state }: Task, untilIdle: boolean): number {
  if (untilIdle) return Number.POSITIVE_INFINITY;
  const settled = state !== 'published' || status === 'closed' || status === 'changed';
  return settled ? settledInterval : openInterval;
}

function waitAfter({ failures, interval }: Entry): number {
  if (failures === 0) return interval;
  return Math.max(interval, Math.min(longestBackoff, openInterval * 2 ** failures));
}
