import type { Result } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import { addUsage, validateResult } from '@sacty/domain/job';
import { earlyObserver } from '@sacty/domain/task';

import { checkInput } from '../errors.js';
import { postpone, problem, settle, type Transition } from '../transitions.js';
import { acceptChoice } from './choice.js';
import { acceptImplementation } from './implementation.js';
import { acceptJudgment } from './judgment.js';
import { acceptObservation } from './observation.js';
import { acceptPlan, acceptSchedule } from './plan.js';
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

/** What a worker reports about its own tools. It has ended, so the verification beside it can go on. */
const toolFailures: ReadonlySet<string> = new Set([
  'cli',
  'auth',
  'limit',
  'turn_limit',
  'output_limit',
  'process',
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
  const { stage } = activeAttempt(turn.task).spec;
  // A report of unmet work stops the task below, so it can be received here.
  checkInput(() => validateResult(result, stage, { holdsUnmet: true }));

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

  // A verification can fail because of its image or of an inspection. Only its own stage knows.
  if (result.problem !== undefined && stage !== 'verify') {
    const early = earlyObserver(task) && toolFailures.has(result.problem.code);
    return early ? postpone(task, result.problem) : problem(task, result.problem);
  }
  try {
    if (result.unmet !== undefined) {
      return await acceptUnmet(deps, { ...turn, task }, result, result.unmet, signal);
    }
    return await accept[stage](deps, { ...turn, task }, result, signal);
  } catch (error) {
    return settle(task, error);
  }
}
