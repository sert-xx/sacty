import { setTimeout as pause } from 'node:timers/promises';

import type { Spec } from '@sacty/contracts/job';
import type { Attempt, Pinned, State, Task } from '@sacty/contracts/task';
import { unmetProblem } from '@sacty/domain/task';

import type { Dependencies } from '../service.js';
import { hold, type Transition } from '../transitions.js';
import { callBackend, confirmStatus, ExecutionFailure, faulted } from './connection.js';
import { closeAttempts } from './ledger.js';
import { activeAttempt } from './turn.js';

type CleanupDependencies = Pick<Dependencies, 'execution' | 'now'>;

// In milliseconds. A container that ends gracefully can take most of the limit.
const removalLimit = 25_000;
const firstPause = 150;
const longestPause = 1_500;

/**
 * Hands the shared environment to the next attempt, or removes the environment
 * of the active one. The state that follows is entered only after the removal
 * has been confirmed. An interruption leaves the task as it is, so the next
 * step repeats the removal. No permission is needed to give up resources.
 */
export async function clean(
  deps: CleanupDependencies,
  task: Task,
  pinned: Pinned,
  signal?: AbortSignal,
): Promise<Transition> {
  const { after, workspace } = task;
  if (after === undefined) return hold(task, pinned);
  if (workspace !== undefined && workspace.retire !== true && continues(task)) return keep(task);
  try {
    await remove(deps, activeAttempt(task).spec, pinned, signal);
  } catch (error) {
    if (error instanceof ExecutionFailure) return faulted(deps, task, error);
    throw error;
  }
  const event = { kind: 'cleaned', detail: '実行環境の終了と破棄を確認しました' };
  return { next: release(task, after), change: { event } };
}

/** A postponed problem or unmet work stops the task as soon as no attempt is left. */
function continues({ after, deferred_problem: deferred, peers = [], unmet }: Task): boolean {
  return after === 'queued' && (peers.length > 0 || (deferred === undefined && unmet === undefined));
}

/** Requests the removal once and waits until the environment is gone. */
async function remove(
  { execution }: CleanupDependencies,
  spec: Spec,
  { backend: config }: Pinned,
  signal: AbortSignal | undefined,
): Promise<void> {
  const removal = async (limit: AbortSignal): Promise<void> => {
    // A choice can have replaced the image since this environment was created.
    const backend = await execution.open({ ...config, image: spec.image });
    await backend.remove(spec, limit);
    for (let delay = firstPause; ; delay = Math.min(2 * delay, longestPause)) {
      const { phase } = confirmStatus(await backend.inspect(spec, limit), spec);
      if (phase === 'missing') return;
      await pause(delay, undefined, { signal: limit });
    }
  };
  await callBackend(removal, signal, removalLimit);
}

function keep(task: Task): Transition {
  const next = structuredClone(closeAttempts(task, [activeAttempt(task)]));
  const { peers = [] } = next;
  activate(next, peers);
  next.state = peers.length > 0 ? 'running' : 'queued';
  delete next.after;
  const detail = '試行を確定し、同じ実行環境を次の担当に引き継ぎました';
  return { next, change: { event: { kind: 'retained', detail } } };
}

/** The task without the removed environment. All attempts in a shared one have ended with it. */
function release(task: Task, after: State): Task {
  const { active, peers = [], workspace: shared } = task;
  // Without a shared environment, the others only go on if the task does. If not,
  // the problem of the first one must not be taken for theirs when they are removed.
  // An explicit restart must remove each old attempt before a new team can start.
  const restarting = active?.replaced === true;
  const goingOn = shared === undefined && after === 'queued';
  const ended = active === undefined ? [] : [active, ...(goingOn ? [] : peers)];
  const next = structuredClone(closeAttempts(task, ended));
  const { deferred_problem: deferred, unmet, workspace } = next;
  const rest = workspace === undefined ? (next.peers ?? []) : [];
  delete next.workspace;
  activate(next, rest);
  if (next.active !== undefined) {
    if (after === 'queued' && !restarting) {
      next.state = 'running';
      delete next.after;
    } else {
      // The pause after a failed connection does not apply to the removal.
      delete next.active.faults;
      delete next.active.not_before;
    }
    return next;
  }

  next.state = after;
  delete next.after;
  delete next.deferred_problem;
  // Why a review has stopped is part of the review. The published version has no problem.
  if (after === 'published') delete next.problem;
  if (unmet !== undefined && after !== 'canceled') {
    // Even after a pause, only a decision about the missing work leads on.
    next.state = 'blocked';
    next.problem = unmetProblem(unmet);
  } else if (after === 'queued' && deferred !== undefined) {
    next.state = 'blocked';
    next.problem = deferred;
  }
  return next;
}

function activate(next: Task, attempts: readonly Attempt[]): void {
  const [active, ...peers] = attempts;
  if (attempts.length > 0) next.active = active;
  else delete next.active;
  if (peers.length > 0) next.peers = peers;
  else delete next.peers;
}
