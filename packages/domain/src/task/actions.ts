import type { ActionKind, Task } from '@sacty/contracts/task';

import { preflight } from '../project.js';
import { latest } from './revision.js';
import { criteria, orchestrated } from './version.js';

/**
 * What a person can do now. The display and the acceptance of an action both
 * use this answer. An action can still fail on evidence outside of the task.
 */
export function actions(task: Task): ActionKind[] {
  // Nobody knows yet what an interrupted write to a page has changed.
  if (task.page_pending !== undefined) return [];
  const output = latest(task);
  const stopped = output?.kind === 'trial' && output.withdrawn === true;
  const possible = actionsByState(task).filter((kind) => !stopped || (kind !== 'accept' && kind !== 'publish'));
  if (canRedirect(task)) possible.push('redirect');
  if (canAmend(task)) possible.push('amend');
  if (canReplan(task)) possible.push('replan');
  return possible;
}

function actionsByState(task: Task): ActionKind[] {
  switch (task.state) {
    case 'queued':
    case 'running':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'proposal':
      return task.stage === 'respond' ? ['approve', 'cancel'] : ['approve', 'revise', 'cancel'];
    case 'ready':
      return ['accept', 'revise', 'cancel'];
    case 'approved':
      return task.github ? ['publish', 'revise', 'cancel'] : ['revise', 'cancel'];
    case 'publishing':
      return ['reconcile'];
    case 'blocked':
      return actionsWhenBlocked(task);
    case 'stopping':
    case 'cleaning':
    case 'published':
    case 'delivered':
    case 'canceled':
      return [];
  }
}

function actionsWhenBlocked(task: Task): ActionKind[] {
  // The attempt still exists. Nothing else may start before it is removed.
  if (task.active !== undefined) return ['cleanup'];
  const { stage, environment, problem } = task;
  const unresolved = environment !== undefined && environment.resolved === undefined;
  if (stage === 'respond' || task.inspecting === true || preflight(task) || unresolved) {
    return ['retry', 'cancel'];
  }
  switch (problem?.code) {
    case 'snapshot':
    case 'reference':
      return ['retry', 'cancel'];
    case 'unsure':
      return ['answer', 'revise', 'cancel'];
    case 'needs_check':
      return ['recheck', 'revise', 'cancel'];
    case 'rework_limit':
    case 'unchanged':
    case 'scope':
    case 'planning_question':
      // The same attempt would end the same way.
      return ['revise', 'cancel'];
    default:
      return ['retry', 'revise', 'cancel'];
  }
}

function idle({ active, peers = [] }: Task): boolean {
  return active === undefined && peers.length === 0;
}

function canRedirect({ stage, active, state, problem }: Task): boolean {
  if (stage !== 'respond' || active !== undefined) return false;
  if (state === 'blocked') return problem !== undefined && problem.code !== 'snapshot';
  return state === 'delivered' || state === 'proposal';
}

function canAmend(task: Task): boolean {
  const { state, stage, problem } = task;
  if (state !== 'paused' && state !== 'ready' && state !== 'approved' && state !== 'blocked') return false;
  if (!orchestrated(task) || !idle(task) || task.inspecting === true) return false;
  if (stage === 'respond' || stage === 'plan' || problem?.code === 'snapshot') return false;
  return criteria(task).length > 0;
}

/** Another division of the work cannot supply a decision, a check or a permission. */
const unplannable: ReadonlySet<string> = new Set([
  'needs_check',
  'unsure',
  'reference',
  'revoked',
  'inspection_unavailable',
  'inspection_basis',
]);

function canReplan(task: Task): boolean {
  const { state, stage, problem } = task;
  if (!canAmend(task) || task.notes_only === true || preflight(task)) return false;
  if (stage === 'choose' || stage === 'replan') return false;
  // An amendment has already ordered the next step.
  if ((task.direct_amendment ?? '') !== '' || (task.amend_request ?? '') !== '') return false;
  return state !== 'blocked' || problem === undefined || !unplannable.has(problem.code);
}
