import { applyLinkedEffect } from '../operations/links.js';
import { checkStep } from '../bundles/verify.js';
import { settleRepair } from '../reviews/resolution.js';
import { isStoreError, type StoreError } from '@sacty/contracts/store';
import type { Pinned, Task } from '@sacty/contracts/task';
import { runningSettings } from '@sacty/domain/project';
import { earlyObserver, publishesItself, target } from '@sacty/domain/task';

import { isApplicationError } from '../errors.js';
import { confirmPermission, WithdrawnError } from '../permission.js';
import type { Settings } from '../ports.js';
import { hold, problem, retainOwner, revoke, settle, type Transition } from '../transitions.js';
import { advance } from './attempt.js';
import { clean } from './cleanup.js';
import { collect } from './collect.js';
import { keepRecord } from './ledger.js';
import { prepare } from './prepare.js';
import { canOverlap, reserve } from './reserve.js';
import type { EngineDependencies, Outcome, Turn } from './turn.js';

/**
 * How a step ended. An `idle` task needs a person before it can continue. With
 * `publish`, its pull request comes next, which is no transition of a step.
 */
import { stepOperation } from '../operations/progress.js';
export type Progress = 'stored' | 'waiting' | 'spare' | 'idle' | 'publish';

/** Follows the message of the store, which names the limit. */
const tooLarge =
  'この依頼だけを止めました。今回の結果は採用せず、保存済みの成果は残しています。管理者が保存先の上限を見直し、起動中の up、serve、work を再起動してから再試行してください。';

/** The number of attempts that may exist at the same time, over all tasks. */
export function concurrency({ config }: Settings): number {
  return Math.max(1, config.defaults.concurrency);
}

/**
 * Performs at most one stored transition of a task. Start it only within the
 * lease of the store. Without `slots`, the task may use the whole limit.
 *
 * Rejects with a StoreError `conflict` if someone changed the task meanwhile.
 * Then nothing is stored, and the backend still has the result for a later step.
 * A state that is too large for the store stops only this task.
 */
export async function step(
  deps: EngineDependencies,
  id: string,
  slots: number | undefined,
  signal?: AbortSignal,
): Promise<Progress> {
  const stored = await deps.tasks.get(id);
  if (
    stored.task.operation &&
    stored.task.state === 'queued' &&
    !stored.task.active &&
    stored.task.operation.step !== 'interpret'
  ) {
    if (slots !== undefined && slots < 1) return 'waiting';
    return stepOperation(deps, stored, signal);
  }
  if (
    stored.task.state === 'queued' &&
    !stored.task.active &&
    stored.task.service_work?.effects?.some((e) => e.status !== 'applied')
  ) {
    if (slots !== undefined && slots < 1) return 'waiting';
    return applyLinkedEffect(deps, stored, signal);
  }
  if (stored.task.bundle?.pending) return checkStep(deps, stored, signal);
  if (publishesItself(stored.task)) return 'publish';
  const outcome = await transition(deps, stored.task, slots, signal);
  if (typeof outcome === 'string') return outcome;
  // A call that was interrupted says nothing about the attempt.
  signal?.throwIfAborted();
  try {
    const { task } = await deps.tasks.save(stored, outcome.next, outcome.change);
    if (publishesItself(task)) return 'publish';
    if (task.external_review && task.state === 'delivered') await settleRepair(deps.tasks, task);
  } catch (error) {
    // A removal adds no more than short records, and what follows it is already decided.
    if (!isStoreError(error, 'too_large') || stored.task.after !== undefined) throw error;
    const { next, change } = refuse(stored.task, outcome.next, error);
    await deps.tasks.save(stored, next, change);
  }
  return 'stored';
}

/**
 * Stops a task whose next state the store cannot take. It goes back to what is
 * stored, so that nothing unsaved can be checked, accepted or published. Only
 * the usage is kept, with its record: the attempt ends here and never reports it again.
 */
function refuse(task: Task, unsaved: Task, { message }: StoreError): Transition {
  const id = unsaved.active?.spec.id;
  const own = perspectives(task).find(({ active }) => active?.spec.id === id) ?? task;
  const base = structuredClone(own);
  retainOwner(base);
  const stopped = problem(base, { code: 'too_large', message: `${message.replace(/。$/, '')}。${tooLarge}` });
  stopped.next.usage = unsaved.usage;
  stopped.next.traffic = unsaved.traffic;
  stopped.next = keepRecord(stopped.next, unsaved, id, 'too_large');
  return stopped;
}

async function transition(
  deps: EngineDependencies,
  task: Task,
  slots: number | undefined,
  signal: AbortSignal | undefined,
): Promise<Outcome | 'idle'> {
  const { state, active } = task;
  const cleaning = state === 'cleaning' || state === 'stopping';
  if (!cleaning && state !== 'queued' && state !== 'running') return 'idle';

  let pinned: Pinned;
  try {
    pinned = await deps.tasks.pinned(task);
  } catch (error) {
    // Nothing else proves which backend owns the resources of the task.
    if (isApplicationError(error, 'snapshot')) return hold(task);
    throw error;
  }
  if (active === undefined && state !== 'queued') return hold(task, pinned);
  // A withdrawn permission must not leave an environment behind.
  if (cleaning) return isDue(deps, task) ? clean(deps, task, pinned, signal) : 'waiting';

  let settings: Settings;
  try {
    settings = await confirmPermission(deps, task, pinned, signal);
  } catch (error) {
    if (error instanceof WithdrawnError) return revoke(task, error.problem);
    throw error;
  }
  // Every later check of this step has to judge by the same settings.
  const confirmed = { ...deps, settings: async () => settings };
  // The permission is about the registered image, and everything from here on about the one that runs.
  const running = runningSettings(task, pinned);
  const turn: Turn = { task, pinned: running, settings, slots: slots ?? concurrency(settings) };
  return state === 'queued' ? start(confirmed, turn, signal) : proceed(confirmed, turn, signal);
}

/** Prepares the environment, or reserves the next attempts if nothing is left to prepare. */
async function start(deps: EngineDependencies, turn: Turn, signal: AbortSignal | undefined): Promise<Outcome> {
  try {
    return (await prepare(deps, turn, signal)) ?? reserve(deps, turn);
  } catch (error) {
    if (isApplicationError(error, 'snapshot')) return hold(turn.task, turn.pinned);
    return settle(turn.task, error);
  }
}

/** Advances the first attempt that is ready for it. A slow one does not delay the others. */
async function proceed(
  deps: EngineDependencies,
  turn: Turn,
  signal: AbortSignal | undefined,
): Promise<Outcome> {
  let waiting: Outcome = 'waiting';
  for (const task of perspectives(turn.task)) {
    if (!isDue(deps, task)) continue;
    if (!isCurrent(task, turn.pinned)) return hold(task, turn.pinned);
    const outcome = await advanceOne(deps, { ...turn, task }, signal);
    if (outcome === 'spare') waiting = outcome;
    else if (outcome !== 'waiting') return outcome;
  }
  return waiting;
}

async function advanceOne(
  deps: EngineDependencies,
  turn: Turn,
  signal: AbortSignal | undefined,
): Promise<Outcome> {
  try {
    const outcome = await advance(deps, turn, signal);
    if (typeof outcome === 'string' || !('result' in outcome)) return outcome;
    return await collect(deps, turn, outcome.result, signal);
  } catch (error) {
    return settle(turn.task, error);
  }
}

/**
 * The task as each of its attempts sees it. The unconfirmed ones come first, so
 * that all reserved workers have started before any result is adopted.
 */
function perspectives({ active, peers = [], ...task }: Task): Task[] {
  const attempts = active === undefined ? peers : [active, ...peers];
  const ordered = attempts.toSorted((a, b) => Number(a.confirmed) - Number(b.confirmed));
  return ordered.map((attempt) => {
    const others = ordered.filter((other) => other !== attempt);
    return { ...task, active: attempt, ...(others.length > 0 && { peers: others }) };
  });
}

function isDue({ now }: Pick<EngineDependencies, 'now'>, { active }: Task): boolean {
  return (active?.not_before ?? 0) <= now();
}

/** Whether the active attempt still belongs to the version, the criteria and the stage of the task. */
function isCurrent(task: Task, pinned: Pinned): boolean {
  const { active, stage } = task;
  if (active === undefined || active.digest !== target(task)) return false;
  return active.spec.stage === stage || (earlyObserver(task) && canOverlap(task, pinned));
}
