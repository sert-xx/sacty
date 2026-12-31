import type { Problem } from '@sacty/contracts/job';
import type { Task, UsageRecord } from '@sacty/contracts/task';
import { chooseProvider, describeHandover, isOutage } from '@sacty/domain/switching';
import { earlyObserver } from '@sacty/domain/task';

import { defer, finish, postpone, problem, type Transition } from '../transitions.js';
import { record } from './ledger.js';
import { activeAttempt, type Turn } from './turn.js';

/**
 * Decides what follows if the active attempt could not use its provider at all,
 * and adds the record of that attempt. Only the record proves it. Without one,
 * this is an ordinary failure, so the same work can never start over unnoticed.
 *
 * The same stage goes on with the other provider, or the task stops for a person.
 * No repair, retry, approval or accepted result is used up or given back. The
 * next reservation chooses again by the settings that are in force by then.
 *
 * `earlier` is the problem of the task before this result. If the failed attempt
 * repeated a rejected reply, the next provider has to know the reason as well.
 */
export function handOver(
  task: Task,
  failure: Problem,
  used: Readonly<UsageRecord> | undefined,
  { pinned, settings }: Pick<Turn, 'pinned' | 'settings'>,
  earlier?: Problem,
): Transition {
  const attempt = activeAttempt(task);
  const ended = record(task, attempt, used, failure.code);
  const own = ended.attempts?.find(({ id }) => id === attempt.spec.id);
  if (own === undefined || !isOutage(own)) return stop(ended, failure);

  // Whatever the task does now, this is why the attempt itself has failed.
  const rejected = failure.code;
  const choice = chooseProvider(ended, own, pinned, settings.config);
  if ('provider' in choice) {
    const next = structuredClone(ended);
    if (next.retries > 0 && earlier !== undefined) next.problem = earlier;
    const event = { kind: 'handover', detail: describeHandover(own, choice.provider) };
    return { ...finish(next, 'queued', event), rejected };
  }
  const { problem: reason } = choice;
  if (earlyObserver(ended) || (ended.peers ?? []).length === 0) return { ...stop(ended, reason), rejected };
  // The attempts beside it can still finish, so that their results are kept.
  const event = { kind: reason.code, detail: reason.message };
  return { ...defer(structuredClone(ended), reason, event), rejected };
}

/** An early observation must not end the verification beside it. */
function stop(task: Task, reason: Problem): Transition {
  return earlyObserver(task) ? postpone(task, reason) : problem(task, reason);
}
