import type { ActionKind, State, Task } from '@sacty/contracts/task';

import { preflight } from '../project.js';
import type { Withdrawal } from '../project.js';
import { latest } from './revision.js';
import { criteria, orchestrated } from './version.js';

/**
 * What a person can do now. The display and the acceptance of an action both
 * use this answer. An action can still fail on evidence outside of the task.
 */
export function actions(task: Task): ActionKind[] {
  // Nobody knows yet what an interrupted write to a page has changed.
  if (task.page_pending !== undefined) return [];
  if (task.unmet !== undefined && waiting.has(task.state)) return actionsWhenUnmet(task);
  if (isRefused(task)) return task.active === undefined ? ['retry', 'cancel'] : ['cleanup'];
  const output = latest(task);
  const stopped = output?.kind === 'trial' && output.withdrawn === true;
  const possible = actionsByState(task).filter((kind) => !stopped || (kind !== 'accept' && kind !== 'publish'));
  if (canRedirect(task)) possible.push('redirect');
  if (canAmend(task)) possible.push('amend');
  if (canReplan(task)) possible.push('replan');
  return possible;
}

/** The states in which a task waits for a person. */
const waiting: ReadonlySet<State> = new Set(['paused', 'blocked', 'proposal', 'ready', 'approved']);

/**
 * Only a decision about the missing work leads on, at every stage. Without one,
 * another attempt would end with the same report.
 */
function actionsWhenUnmet(task: Task): ActionKind[] {
  if (task.active !== undefined) return ['cleanup'];
  return canAmend(task) ? ['answer', 'cancel', 'amend'] : ['answer', 'cancel'];
}

/** Every reason for which the settings in force refuse an accepted task. */
const refusals: Readonly<Record<Withdrawal, true>> = {
  revoked: true,
  unregistered: true,
  moved: true,
  forbidden: true,
};

/**
 * No correction of the work restores a permission, so the next step would only
 * be refused again. Once it is restored, a retry continues with what was fixed
 * at intake.
 */
function isRefused({ state, problem }: Task): boolean {
  return state === 'blocked' && problem !== undefined && Object.hasOwn(refusals, problem.code);
}

function actionsByState(task: Task): ActionKind[] {
  switch (task.state) {
    case 'queued':
    case 'running':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'proposal':
      if (task.stage !== 'respond') return ['approve', 'revise', 'cancel'];
      return canImplement(task) ? ['approve', 'cancel'] : ['cancel'];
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

/**
 * A question about a registered project is accepted without an environment, and
 * nothing adds one later. Its proposal can only lead to a change as the source
 * of a new request, which selects an environment.
 */
function canImplement({ definition, environment }: Task): boolean {
  return definition === undefined || environment !== undefined;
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

/** Another division of the work cannot supply a decision, a check or a source. */
const unplannable: ReadonlySet<string> = new Set([
  'needs_check',
  'unsure',
  'reference',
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
