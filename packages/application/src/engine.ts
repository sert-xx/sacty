import { work } from './engine/schedule.js';
import { step } from './engine/step.js';
import type { EngineDependencies } from './engine/turn.js';
import type { Engine } from './service.js';

/**
 * Moves the tasks forward. Both methods need the lease of the store, so that
 * no two processes ever advance the same attempt.
 */
export function createEngine(deps: EngineDependencies): Engine {
  return {
    async step(id, signal = new AbortController().signal) {
      await deps.store.withLease(signal, (active) => step(deps, id, undefined, active));
    },
    work: (untilIdle, signal = new AbortController().signal) =>
      work(deps, (id, slots, active) => step(deps, id, slots, active), untilIdle, signal),
  };
}
