import { coordinate } from './bundles/coordinate.js';
import { publishesItself } from '@sacty/domain/task';

import { publishUnattended } from './decisions/publication.js';
import { work } from './engine/schedule.js';
import { type Progress, step } from './engine/step.js';
import { createRounds } from './pulls/rounds.js';
import { type PullDependencies, watchPull } from './pulls/watch.js';
import type { Engine } from './service.js';
import { auditQueue } from './audit/queue.js';
import { readEntry } from './tasks.js';

/** The body of a task can be large, so only a few are held at a time. */
const batch = 50;

/**
 * Moves the tasks forward. Both methods need the lease of the store, so that
 * no two processes ever advance the same attempt. Only `work` publishes, and only
 * `work` looks at what has been published.
 */
export function createEngine(
  deps: PullDependencies,
  collect?: (signal: AbortSignal) => Promise<void>,
  worker = deps,
): Engine {
  return {
    async step(id, signal = new AbortController().signal) {
      await deps.store.withLease(signal, async (active) => {
        const result = await step(deps, id, undefined, active);
        const { task } = await deps.tasks.get(id);
        const parent = task.member?.parent ?? (task.bundle ? id : undefined);
        if (parent) await coordinate(deps, active, parent);
        return result;
      });
    },
    async work(untilIdle, signal = new AbortController().signal) {
      const audits = auditQueue(worker);
      const next = (id: string, slots: number, active: AbortSignal): Promise<Progress> =>
        advance(worker, id, slots, active);
      const findLeft = (active: AbortSignal): Promise<string[]> => findUnpublished(deps, active);
      const look = (id: string, active: AbortSignal): Promise<void> => watchPull(deps, id, active);
      // An earlier connection to GitHub cannot read a feed. There, only a person looks.
      const watching = deps.github.readPullFeed !== undefined;
      const startRounds = watching ? () => createRounds(worker, look, untilIdle) : undefined;
      await work(
        worker,
        next,
        untilIdle,
        signal,
        findLeft,
        startRounds,
        collect,
        async (active, damaged, idle) => {
          const changed = await coordinate(deps, active, undefined, damaged);
          const advanced = await audits(active, idle && !changed);
          return changed || advanced;
        },
      );
    },
  };
}

/** One step, and the pull request that follows it if the task does not wait for a person. */
async function advance(
  deps: PullDependencies,
  id: string,
  slots: number,
  signal: AbortSignal,
): Promise<Progress> {
  const progress = await step(deps, id, slots, signal);
  if (progress !== 'publish') return progress;
  await publishUnattended(deps, id, signal);
  return 'stored';
}

/**
 * The verified tasks whose publication an earlier scheduler has not begun, however
 * long ago that was. Only the tasks in the one state that permits it are read. One
 * that has begun, or has failed, is never among them. If the permission is gone by
 * now, the attempt leaves the reason with the task.
 */
async function findUnpublished(
  { store }: Pick<PullDependencies, 'store'>,
  signal: AbortSignal,
): Promise<string[]> {
  const found: string[] = [];
  for (let after = ''; ;) {
    signal.throwIfAborted();
    const records = await store.scan(after, batch, 'ready');
    const last = records.at(-1);
    if (last === undefined) return found;
    for (const task of records.map(readEntry)) {
      if (!('damaged' in task) && publishesItself(task)) found.push(task.id);
    }
    after = last.id;
  }
}
