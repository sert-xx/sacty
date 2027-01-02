import { Outage, type Result } from '@sacty/contracts/job';
import { recordCalls } from '../operations/links.js';
import type { Stage } from '@sacty/contracts/policy';
import type { UsageRecord } from '@sacty/contracts/task';
import { addUsage, validateResult } from '@sacty/domain/job';
import { earlyObserver } from '@sacty/domain/task';

import { ApplicationError, checkInput } from '../errors.js';
import { openReview, postpone, problem, settle, type Transition } from '../transitions.js';
import { acceptChoice } from './choice.js';
import { handOver } from './handover.js';
import { acceptImplementation } from './implementation.js';
import { acceptJudgment } from './judgment.js';
import { record, usageOf } from './ledger.js';
import { acceptObservation } from './observation.js';
import { acceptPlan, acceptSchedule } from './plan.js';
import { acceptPullJudgment, acceptPullOpinion, acceptPullReport, stopUnmetReview } from './pull-review.js';
import { acceptResponse } from './response.js';
import { acceptReview } from './review.js';
import { payloadSize } from './traffic.js';
import { activeAttempt, type EngineDependencies, type Turn } from './turn.js';
import { acceptUnmet } from './unmet.js';
import { acceptVerification } from './verification.js';

type Accept = (
  deps: EngineDependencies,
  turn: Turn,
  result: Result,
  signal?: AbortSignal,
) => Promise<Transition>;

const accept: Readonly<Record<Stage, Accept>> = {
  choose: acceptChoice,
  respond: acceptResponse,
  plan: acceptPlan,
  replan: acceptSchedule,
  implement: acceptImplementation,
  verify: acceptVerification,
  review: acceptReview,
  observe: acceptObservation,
  decide: acceptJudgment,
};

/** The stages of a review after the publication. Their results never reach the evidence before it. */
const acceptPull: Readonly<Partial<Record<Stage, Accept>>> = {
  review: acceptPullOpinion,
  observe: acceptPullReport,
  decide: acceptPullJudgment,
};

/** The worker could not use its provider at all, so another one may do the same work. */
const outages: ReadonlySet<string> = new Set(Object.values(Outage));

/** What a worker reports about its own tools. It has ended, so the verification beside it can go on. */
const toolFailures: ReadonlySet<string> = new Set([
  'cli',
  'auth',
  'limit',
  'turn_limit',
  'output_limit',
  'process',
  'unexpected_model',
]);

/**
 * Turns the result of the active attempt into the next state. Whatever becomes
 * of the result, its usage is stored in the same transition, so that a restart
 * never counts it twice.
 *
 * Rejects with `invalid` if the result breaks the contract. Its numbers cannot
 * be trusted then either.
 */
export async function collect(
  deps: EngineDependencies,
  turn: Turn,
  result: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const attempt = activeAttempt(turn.task);
  // A report of unmet work stops the task below, so it can be received here.
  checkInput(() => validateResult(result, attempt.spec.stage, { holdsUnmet: true }));
  const used = await usageOf(deps.tasks, turn.task, attempt, result.usage);
  const transition = await receive(deps, turn, result, used, signal);
  return { ...transition, next: record(transition.next, attempt, used, transition.rejected) };
}

/** What the result leads to. A handover already needs the record, and nothing adds it twice. */
async function receive(
  deps: EngineDependencies,
  turn: Turn,
  result: Result,
  used: UsageRecord | undefined,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { stage } = activeAttempt(turn.task).spec;
  const task = structuredClone(turn.task);
  delete task.problem;
  task.traffic.received_bytes += payloadSize(result);
  const usage = addUsage(task.usage, result.usage);
  if (usage === undefined) {
    return problem(task, {
      code: 'usage',
      message: '使用量の合計が記録可能な範囲を超えました。実行先の記録を確認してください。',
    });
  }
  task.usage = usage;

  try {
    recordCalls(task, result.service_calls);
  } catch (error) {
    return settle(task, error);
  }
  // A verification can fail because of its image or of an inspection. Only its own stage knows.
  if (result.problem !== undefined && stage !== 'verify') {
    if (outages.has(result.problem.code)) {
      return handOver(task, result.problem, used, turn, turn.task.problem);
    }
    const early = earlyObserver(task) && toolFailures.has(result.problem.code);
    return early ? postpone(task, result.problem) : problem(task, result.problem);
  }
  const reviewing = openReview(task) !== undefined;
  try {
    if (result.unmet !== undefined) {
      if (reviewing) return stopUnmetReview(task, result, result.unmet);
      return await acceptUnmet(deps, { ...turn, task }, result, result.unmet, signal);
    }
    const adopt = reviewing ? acceptPull[stage] : accept[stage];
    if (adopt === undefined) throw new ApplicationError('snapshot');
    return await adopt(deps, { ...turn, task }, result, signal);
  } catch (error) {
    return settle(task, error);
  }
}
