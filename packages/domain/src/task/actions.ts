import type { ActionKind, State, Task } from '@sacty/contracts/task';

import { preflight } from '../project.js';
import type { Withdrawal } from '../project.js';
import { stopped } from './revision.js';
import { stoppedProposal } from './development.js';
import { criteria, orchestrated } from './version.js';

/**
 * What a person can do now. The display and the acceptance of an action both
 * use this answer. An action can still fail on evidence outside of the task.
 */
export function actions(task: Task): ActionKind[] {
  const pending = task.service_work?.effects?.find((effect) => effect.status !== 'applied');
  if (pending) {
    // A send is never repeatable. Once claimed, wait until the driver records its result.
    if (pending.status === 'sending' || task.state === 'canceled') return [];
    return ['cancel'];
  }
  if (task.operation) {
    if (task.state === 'blocked' && task.active) return ['cleanup'];
    if (task.operation.step !== 'interpret') return [];
    return ordinaryActions(task).filter((kind) =>
      ['cancel', 'cleanup', 'retry', 'pause', 'resume'].includes(kind),
    );
  }
  if (task.bundle) {
    if (task.bundle.stopping) return task.state === 'blocked' && task.active ? ['cleanup'] : [];
    if (task.state === 'coordinating' || task.bundle.pending) return ['cancel'];
    return ordinaryActions(task).filter((kind) =>
      ['revise', 'pause', 'resume', 'retry', 'cleanup', 'cancel', 'answer'].includes(kind),
    );
  }
  if (task.member) {
    if (task.group_stopped) {
      if (task.state === 'publishing') return ['reconcile'];
      return task.state === 'blocked' && task.active ? ['cleanup'] : [];
    }
    if (task.member.role === 'reference')
      return ordinaryActions(task).filter((kind) =>
        ['pause', 'resume', 'retry', 'cleanup', 'answer'].includes(kind),
      );
    return ordinaryActions(task).filter(
      (kind) =>
        !['approve', 'replan', 'redirect', 'cancel'].includes(kind) &&
        (task.state !== 'proposal' || kind === 'cleanup'),
    );
  }
  if (task.repair_pull?.confirmed && task.repair_pull.writable) return [];
  if (task.external_review)
    return ordinaryActions(task).filter((kind) =>
      ['cancel', 'cleanup', 'retry', 'pause', 'resume'].includes(kind),
    );
  if (task.repair_pull)
    return ordinaryActions(task).filter(
      (kind) =>
        kind !== 'publish' && kind !== 'reconcile' && !(kind === 'accept' && task.repair_pull?.writable),
    );
  return ordinaryActions(task);
}
function ordinaryActions(task: Task): ActionKind[] {
  // Nobody knows yet what an interrupted write to a page has changed.
  if (task.page_pending !== undefined) return [];
  if (overtaken(task)) return ['cancel'];
  if (['proposal', 'ready', 'approved'].includes(task.state) && stoppedProposal(task)) return ['cancel'];
  if (task.unmet !== undefined && waiting.has(task.state)) return actionsWhenUnmet(task);
  if (isRefused(task)) return task.active === undefined ? ['retry', 'cancel'] : ['cleanup'];
  const held = stopped(task);
  const possible = actionsByState(task).filter((kind) => !held || !reliesOnVersion(task, kind));
  if (canRedirect(task)) possible.push('redirect');
  if (canAmend(task)) possible.push('amend');
  if (canReplan(task)) possible.push('replan');
  return possible;
}

/**
 * Whether the scheduler has to publish the task, without waiting for a person. A
 * publication that has failed leaves its problem, and from then on only a person
 * repeats it. It is no permission: the settings in force still decide.
 */
export function publishesItself(task: Task): boolean {
  const { pr_first: first, problem, state } = task;
  return first === true && state === 'ready' && problem === undefined && actions(task).includes('publish');
}

/**
 * Whether GitHub has shown that people merged the version before this revision. The
 * pull request can never take the revision, so neither another attempt nor another
 * revision leads on. The version stays available as a patch, and nobody has approved it.
 */
export function overtaken({ pr_first: first, pr_previous: previous, problem, state }: Task): boolean {
  return first === true && previous !== undefined && state === 'ready' && problem?.code === 'previous_merged';
}

/**
 * Whether a look has shown that people merged the version before this revision, while
 * the revision had stopped. That approves and delivers nothing of the revision. Unlike
 * `overtaken`, it leaves the reason of the stop and every action as they are, and it
 * stays known if a person goes on or cancels.
 */
export function mergedMeanwhile(task: Task): boolean {
  const { pr_feed: feed, pr_first: first, pr_head: head, pr_previous: previous, state } = task;
  if (first !== true || state === 'published' || head !== undefined || previous === undefined) return false;
  return feed?.status === 'merged' && feed.head === previous;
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
export function isRefused({ state, problem }: Task): boolean {
  return state === 'blocked' && problem !== undefined && Object.hasOwn(refusals, problem.code);
}

function actionsByState(task: Task): ActionKind[] {
  switch (task.state) {
    case 'coordinating':
      return [];
    case 'queued':
    case 'running':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'proposal':
      if (task.development?.conditions.implementation_stop) return ['revise', 'cancel'];
      if (task.stage !== 'respond' || task.development?.conditions.kind === 'plan')
        return ['approve', 'revise', 'cancel'];
      return canImplement(task) ? ['approve', 'cancel'] : ['cancel'];
    case 'ready':
      // The merge on GitHub is the approval, so there must not be another one here.
      return task.pr_first === true ? ['publish', 'revise', 'cancel'] : ['accept', 'revise', 'cancel'];
    case 'approved':
      return task.github ? ['publish', 'revise', 'cancel'] : ['revise', 'cancel'];
    case 'publishing':
      return ['reconcile'];
    case 'published':
      return actionsWhenPublished(task);
    case 'blocked':
      return actionsWhenBlocked(task);
    case 'stopping':
    case 'cleaning':
    case 'delivered':
    case 'canceled':
      return [];
  }
}

/**
 * Nothing takes back a merge. A closed or changed pull request can still be
 * restored. Only an open one with a known commit can be revised, because the
 * revision continues exactly that commit.
 */
function actionsWhenPublished({ pr_first: first, pr_head: head, pr_status: status }: Task): ActionKind[] {
  if (first !== true || status === 'merged') return [];
  return status === 'open' && head !== undefined ? ['reconcile', 'revise'] : ['reconcile'];
}

/**
 * Whether an action hands the current version on, which a person can have
 * stopped. A revision only does so once the version is in a pull request, because
 * it goes on from there.
 */
function reliesOnVersion({ state }: Task, kind: ActionKind): boolean {
  return kind === 'accept' || kind === 'publish' || (kind === 'revise' && state === 'published');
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
 * An unbound proposal cannot authorize work. A registered consultation first
 * needs the separate confirmation of a working target and environment.
 */
function canImplement({ definition, environment }: Task): boolean {
  return definition === undefined || environment !== undefined;
}

function idle({ active, peers = [] }: Task): boolean {
  return active === undefined && peers.length === 0;
}

function canRedirect({ stage, active, state, problem, development }: Task): boolean {
  if (development) return false;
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
