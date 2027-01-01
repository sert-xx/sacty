import type { BehaviorRun, Task } from '@sacty/contracts/task';

import type { BehaviorHistory } from '../behavior.js';
import { behaviorHistory, currentRun, nextStep } from '../behavior.js';
import { withdrawn } from './feedback.js';
import { verified } from './version.js';

/** The finished comparison of the current version, unless a check has failed or is still missing. */
export function currentBehavior(task: Task): BehaviorRun | undefined {
  return verified(task) ? currentRun(task) : undefined;
}

/** The current comparison with the earlier ones and the repairs that still ask for a confirmation. */
export function currentHistory(task: Task): BehaviorHistory | undefined {
  const current = currentBehavior(task);
  if (current === undefined) return undefined;
  return behaviorHistory(task, current, (ref) => withdrawn(task, ref));
}

/** Whether an observer still has to propose the operation to compare. */
export function exploring({ stage, measuring }: Task): boolean {
  return stage === 'observe' && measuring !== undefined && nextStep(measuring) === 'propose';
}
