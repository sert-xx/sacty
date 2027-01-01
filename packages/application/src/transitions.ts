/**
 * How a task moves on, without reading or saving anything. A function that
 * takes `next` changes that unsaved copy. One that takes `task` leaves it as it
 * is and answers with a new copy.
 */
import { digest } from '@sacty/contracts/digest';
import type { Problem } from '@sacty/contracts/job';
import { counterexample } from '@sacty/contracts/policy';
import type { EventDraft, Object as StoredObject } from '@sacty/contracts/store';
import type { BehaviorRun, Pinned, PullReview, State, Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { behaviorStage, nextStep, startRun, withoutOperation } from '@sacty/domain/behavior';
import { unregisteredInspection } from '@sacty/domain/project';
import {
  criteria,
  earlyObserver,
  exploring,
  orchestrated,
  shorten,
  unmetProblem,
  validAssignment,
} from '@sacty/domain/task';

import { ApplicationError, isApplicationError, type ApplicationErrorCode } from './errors.js';
import { evidence } from './evidence.js';
import { addInspection } from './outputs.js';
import { revoked } from './permission.js';
import type { Change } from './tasks.js';

/** The next state of a task with everything that has to be saved together with it. */
export interface Transition {
  next: Task;
  change: Change;
  /**
   * The code of the failure of the active attempt. Absent if its result was
   * adopted, even if the task then waits for a person. Only for its record.
   */
  rejected?: string;
}

/**
 * Enters a state. An attempt is removed first, so the state is only noted until
 * then. An interruption in between repeats the removal, never the work.
 *
 * A task with unmet work stops here instead, whichever stage has just ended.
 * Attempts that run at the same time still finish, so that their work is kept.
 */
export function finish(
  next: Task,
  state: State,
  event: EventDraft,
  objects: readonly StoredObject[] = [],
): Transition {
  const { active, unmet } = next;
  const stops = unmet !== undefined && (state !== 'queued' || !hasPeers(next));
  const after = stops ? 'blocked' : state;
  if (stops) next.problem = unmetProblem(unmet);
  if (active === undefined) {
    next.state = after;
  } else {
    next.state = 'cleaning';
    next.after = after;
    delete active.faults;
    delete active.not_before;
  }
  return { next, change: { event, objects } };
}

/**
 * The review of the published version that is in progress. Undefined at every
 * other time, also while a repair that a review has proposed is being made.
 */
export function openReview({ pr_review: review }: Pick<Task, 'pr_review'>): PullReview | undefined {
  return review?.phase === 'observing' || review?.phase === 'deciding' ? review : undefined;
}

/**
 * Ends the review of a published version with its outcome. The task returns to
 * the state and the stage of the publication, whose evidence has not changed.
 * What follows from the outcome is decided elsewhere, after another look at GitHub.
 */
export function endReview(
  next: Task,
  review: PullReview,
  event: EventDraft,
  objects?: readonly StoredObject[],
): Transition {
  next.pr_review = review;
  next.stage = orchestrated(next) ? 'decide' : 'review';
  next.retries = 0;
  delete next.problem;
  return finish(next, 'published', event, objects);
}

/**
 * Ends a review that could not be finished. This is no pass. It is no problem of
 * the published version either, so the pull request can still be followed.
 */
export function stopReview(
  next: Task,
  failure: Readonly<Problem>,
  objects?: readonly StoredObject[],
): Transition {
  const { pr_review: review } = next;
  if (review === undefined) throw new TypeError('進行中の PR のレビューがありません');
  // The failure can advise a retry, but no action repeats a review, and no result of the checks does.
  const advice =
    'この版は、対象に書き込める人の新しい投稿か投稿の編集がない限り、レビューし直しません。CI の変化だけでは再開しないため、PR を直接確認してください。';
  const summary = `PR のレビューを終えられませんでした。${sentence(failure.message)}${advice}`;
  const event = { kind: failure.code, detail: summary };
  const transition = endReview(next, { ...review, phase: 'incomplete', summary }, event, objects);
  // The record of an unanswered attempt still needs the reason. It ends with the environment.
  if (next.active !== undefined) next.problem = { ...failure };
  return transition;
}

/**
 * Decides what a failure of the active attempt leads to. A reply that cannot be
 * used is requested once more. If it fails again, parallel attempts may still
 * finish before the task stops, because their results do not depend on it.
 */
export function problem(task: Task, failure: Problem): Transition {
  const decide = openReview(task) === undefined ? afterFailure : afterReviewFailure;
  return { ...decide(task, failure), rejected: failure.code };
}

/** Repeats the same replies as before a publication, but never stops the published version. */
function afterReviewFailure(task: Task, { code, message }: Problem): Transition {
  const next = structuredClone(task);
  const repeatable = code === 'invalid_output' || (code === 'timeout' && next.stage === 'observe');
  if (!repeatable || next.retries > 0) return stopReview(next, { code, message });
  next.retries = 1;
  next.problem = { code, message };
  const detail = `${message} この結果だけを1回取り直します。`;
  return finish(next, 'queued', { kind: 'retry_output', detail });
}

function afterFailure(task: Task, { code, message }: Problem): Transition {
  const next = structuredClone(task);
  const { lens = '', part = 0 } = next.active ?? {};
  const failure = { code, message };
  const invalid = code === 'invalid_output';
  const unobserved = invalid || code === 'timeout';
  const retry = (kind: string, detail: string): Transition => {
    next.problem = failure;
    return finish(next, 'queued', { kind, detail });
  };

  if (unobserved && earlyObserver(next)) {
    next.observer_retries = { ...next.observer_retries, [lens]: message };
    const detail = `${lens} · 検証後にこの観点を取り直します。${message}`;
    return finish(next, 'queued', { kind: 'retry_observer', detail });
  }
  discardEarly(next);

  if (invalid && validAssignment(next)) {
    const assignment = next.parts?.[part - 1];
    if (assignment !== undefined && assignment.retry === undefined) {
      assignment.retry = message;
      return retry('retry_output', `担当 ${part} の応答だけを1回取り直します。${message}`);
    }
    if (hasPeers(next)) return defer(next, failure, { kind: code, detail: message });
  } else if (unobserved && next.stage === 'observe') {
    const { observer_retries: tried = {}, measuring, active } = next;
    if (!Object.hasOwn(tried, lens)) {
      next.observer_retries = { ...tried, [lens]: message };
      return retry('retry_observer', `${lens} · ${message} この観点だけを1回取り直します。`);
    }
    if (lens === counterexample && active !== undefined && measuring !== undefined && exploring(next)) {
      const run = withoutOperation(measuring, active.spec.id);
      return recordRun(next, run, { kind: 'operation_unavailable', detail: run.summary ?? '' });
    }
    if (hasPeers(next)) return defer(next, failure, { kind: code, detail: `${lens} · ${message}` });
  } else if (invalid && next.retries === 0) {
    next.retries = 1;
    return retry('retry_output', `${message} この結果だけを1回取り直します。`);
  }
  next.problem = failure;
  return finish(next, 'blocked', { kind: code, detail: message });
}

const settled: Partial<Record<ApplicationErrorCode, string>> = {
  snapshot: 'snapshot',
  sharing: 'reference',
  invalid: 'invalid_output',
};

/**
 * Turns a failed acceptance into its problem. Everything else is thrown again:
 * an interruption, a failed store and a mistake in the code say nothing about
 * the attempt.
 */
export function settle(task: Task, error: unknown): Transition {
  const code = isApplicationError(error) ? settled[error.code] : undefined;
  if (code === undefined || !isApplicationError(error)) throw error;
  return problem(task, { code, message: sentence(error.message) });
}

/**
 * Stops a task whose fixed inputs cannot be confirmed. Without its settings,
 * nobody knows where its attempt runs, so a person has to start the removal
 * once they are restored. An outcome that already waits for a removal stays.
 */
export function hold(task: Task, pinned?: Pinned): Transition {
  const next = structuredClone(task);
  const message = sentence(new ApplicationError('snapshot').message);
  retainOwner(next);
  if (next.after === undefined && openReview(next) !== undefined) {
    const stopped = stopReview(next, { code: 'snapshot', message });
    // The outcome stays, but only a person can start the removal.
    if (pinned === undefined && next.active !== undefined) next.state = 'blocked';
    return stopped;
  }
  if (next.after === undefined) {
    next.problem = { code: 'snapshot', message };
    if (next.active !== undefined) next.after = 'blocked';
  }
  const removable = pinned !== undefined && next.workspace !== undefined && next.after === 'blocked';
  next.state = removable ? 'cleaning' : 'blocked';
  return { next, change: { event: { kind: 'snapshot', detail: message } } };
}

/** Stops a task that the current settings no longer permit, and removes its environment. */
export function revoke(task: Task, reason: Readonly<Problem> = revoked): Transition {
  const next = structuredClone(task);
  retainOwner(next);
  return problem(next, reason);
}

/**
 * Notes that an early observer could not run. The verification at the same time
 * is not affected, so the task only stops once its result has been stored.
 */
export function postpone(task: Task, { code, message }: Problem): Transition {
  const next = structuredClone(task);
  const detail = `${next.active?.lens ?? ''} · ${message} 実行中の検証結果を保存してから再開を待ちます。`;
  return { ...defer(next, { code, message }, { kind: 'observation_unavailable', detail }), rejected: code };
}

/** Reports the failure of the active attempt only after the attempts beside it have finished. */
export function defer(next: Task, failure: Problem, event: EventDraft): Transition {
  next.deferred_problem ??= failure;
  return finish(next, 'queued', event);
}

function hasPeers({ peers = [] }: Task): boolean {
  return peers.length > 0;
}

/** An idle environment also has to be removed, so it takes the place of the attempt. */
export function retainOwner(next: Task): void {
  if (next.active !== undefined || next.workspace === undefined) return;
  next.active = {
    spec: { ...next.workspace.spec },
    digest: '',
    started: 0,
    deadline: 0,
    created: true,
    confirmed: false,
    dispatched: false,
  };
}

/**
 * Drops what observers reported before the verification of the version has
 * finished, and stops those that still run. A measurement comes after the
 * verification, so its reports are kept. Without them it could never go on.
 */
export function discardEarly(next: Task): void {
  if (next.stage !== 'verify' || next.measuring !== undefined) return;
  clearObservations(next);
  if (hasPeers(next) && next.workspace !== undefined) next.workspace.retire = true;
}

/** Forgets the checks of the current version. Their records stay in the history. */
export function clearChecks(next: Task): void {
  delete next.checks;
  delete next.check_notes;
  delete next.checked;
  delete next.check_seal;
}

/** Forgets every opinion about the current version, for another version or other criteria. */
export function clearObservations(next: Task): void {
  delete next.reviews;
  delete next.reports;
  delete next.observer_retries;
  delete next.observation_seal;
  delete next.measuring;
  delete next.deferred_problem;
}

/**
 * Continues after the last report on a verified version, with a comparison if
 * the project has one. The run is bound to the version, its checks and the
 * settings, so call this after all of them have been set.
 */
export function afterObservations(next: Task, { project, backend }: Pinned): void {
  next.stage = 'decide';
  if (project.comparison === undefined) return;
  next.measuring = startRun(next, criteria(next), project.comparison, backend.image);
  next.stage = behaviorStage(next.measuring);
}

/** Stores one accepted step of a comparison. A finished one joins the history of the task. */
export function recordRun(task: Task, run: BehaviorRun, event: EventDraft): Transition {
  const { id } = run;
  if (id === undefined) throw new TypeError('測定した試行を特定できません');
  const next = structuredClone(task);
  next.retries = 0;
  delete next.problem;
  delete next.observer_retries?.[counterexample];
  next.stage = behaviorStage(run);
  if (nextStep(run) === 'judge') {
    next.behavior = [...(next.behavior ?? []), run];
    delete next.measuring;
  } else {
    next.measuring = run;
  }
  return finish(next, 'queued', event, [evidence(`behavior/${id}`, run)]);
}

/** Starts another division of the remaining work. Work that was merged before is kept. */
export function beginPlan(next: Task, trigger: string): void {
  next.work_order = { trigger: trigger.trim().split(/\s+/).join(' ') };
  if (next.merge?.summary) next.work_order.completed = next.merge.summary;
  next.stage = 'replan';
  next.retries = 0;
  delete next.parts;
  delete next.problem;
  clearObservations(next);
}

/**
 * Keeps merged work that nobody has verified. The next assignment starts from
 * it, but it is never a version that a person can accept. Save the returned
 * object together with the task.
 */
export function checkpoint(next: Task, id: string, delta: Delta, summary: string): StoredObject {
  next.merge = { id, digest: digest(delta), summary: shorten(summary, 600) };
  return evidence(`merge/${id}`, delta);
}

/**
 * Leads a consultation to the registered inspections. Without any, no agent
 * stands in for them: the task ends with a report that nothing was checked.
 */
export function beginInspection(next: Task, { project }: Pick<Pinned, 'project'>): Transition {
  next.retries = 0;
  delete next.problem;
  delete next.guidance;
  if ((project.inspections ?? []).length > 0) {
    next.route_reason = '依頼された点検に、運用者が登録した検査を使います。';
    next.stage = 'verify';
    next.inspecting = true;
    return finish(next, 'queued', { kind: 'inspect', detail: next.route_reason });
  }
  const selecting = next.definition !== undefined && !next.environment;
  next.route_reason = selecting
    ? '点検は未実施です。作業対象と点検に使う環境を確認してください。'
    : '点検を選びましたが、このプロジェクトには検査の登録がありません。';
  const report = selecting
    ? {
        summary: next.route_reason,
        limit: '登録された点検をこの依頼から選べます。対象で使える点検がなければ検査は始まりません。',
        items: [],
      }
    : unregisteredInspection();
  const artifact = addInspection(next, report);
  return finish(next, 'delivered', { kind: 'inspected', detail: report.summary }, [artifact]);
}

/** Rules explain themselves without a full stop, but another sentence follows here. */
function sentence(text: string): string {
  return text.endsWith('。') ? text : `${text}。`;
}
