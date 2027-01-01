import { digest } from '@sacty/contracts/digest';
import type { Order } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Part, Task } from '@sacty/contracts/task';
import { pendingParts, shorten, validAssignment } from '@sacty/domain/task';
import { compare, limitMessage } from '@sacty/domain/worktree';

import { gather, type Gathered, workingFiles } from '../content.js';
import { ApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import { beginPlan, checkpoint, finish, problem, type Transition } from '../transitions.js';
import {
  adopt,
  applyEdits,
  type CandidateDependencies,
  outOfScope,
  received,
  scopeProblem,
  type Work,
} from './candidate.js';
import { repair } from './conclude.js';

/**
 * Keeps the work on one assignment. It stays private until the last author of
 * the group replies. That reply also merges the group in the same save.
 */
export async function acceptPart(
  deps: CandidateDependencies,
  work: Work,
  signal?: AbortSignal,
): Promise<Transition> {
  const { turn, attempt, result, base } = work;
  const { task } = turn;
  const { part: number = 0, spec } = attempt;
  if (!validAssignment(task)) throw new ApplicationError('snapshot');
  const { changes = {}, summary = '', dependency = '' } = result;
  const outside = scopeProblem(work, changes);
  if (outside !== undefined) return problem(task, outside);

  // Every author of a group starts from the same files.
  const start = await workingFiles(deps, task, base);
  const edited = applyEdits(
    start,
    changes,
    '担当分の変更を分担開始時の版に適用できません。変更先を確認してください。',
  );
  if ('problem' in edited) return problem(task, edited.problem);
  const delta = compare(start, edited.files);
  const part: Part = { id: spec.id, digest: digest(delta), summary };
  if (dependency !== '') part.dependency = dependency;
  const parts = (task.parts ?? []).with(number - 1, part);

  if (pendingParts(task).length > 1) {
    const { next, objects } = received(work);
    next.parts = parts;
    const event = { kind: 'part', detail: `担当 ${number} の作業を保存しました。${summary}` };
    return finish(next, 'queued', event, [...objects, evidence(`part/${spec.id}`, delta)]);
  }

  let gathered: Gathered;
  try {
    gathered = await gather(deps, { ...task, parts }, base, { id: spec.id, delta });
  } catch (error) {
    const message = limitMessage(error);
    if (message === '') throw error;
    return problem(task, outOfScope(message));
  }
  if (gathered.issue !== '') return resolveIssue(deps, work, gathered, signal);
  const { work_order: order } = task;
  // The group is one-based, so it is also the position of the following one.
  const following = order?.schedule?.groups.at(order.group ?? 0);
  if (order !== undefined && following !== undefined) return startGroup(work, gathered, order, following);
  const merged = shorten(gathered.summary, 240);
  return adopt(deps, work, { delta: gathered.draft, summary: merged, origin: 'group' }, signal);
}

/** Hands the merged but unverified work to the authors of the next group. */
function startGroup(
  work: Work,
  { draft, summary }: Gathered,
  order: Order,
  following: readonly string[],
): Transition {
  const { group = 0 } = order;
  const { next, objects, record } = merge(work, draft, summary);
  next.work_order = { ...order, group: group + 1, completed: summary };
  next.parts = following.map(() => ({}));
  const detail = `担当グループ ${group} の作業を保存しました。未検証です。`;
  return finish(next, 'queued', { kind: 'checkpoint', detail }, [...objects, record]);
}

/**
 * Resolves a conflict or a reported dependency. The order of the work is
 * planned again at most once for each task. After that, a single author
 * completes the merged work, or it is held for a person.
 */
async function resolveIssue(
  deps: CandidateDependencies,
  work: Work,
  { draft, summary, issue, conflict }: Gathered,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { task, pinned } = work.turn;
  const { next, objects, record } = merge(work, draft, summary);
  const planned =
    task.work_order !== undefined || task.auto_planned === true || (task.schedules ?? []).length > 0;
  if (!planned && (!conflict || task.reworks < task.max_reworks)) {
    if (conflict) next.reworks += 1;
    next.auto_planned = true;
    beginPlan(next, issue);
    return finish(next, 'queued', { kind: 'dependency', detail: issue }, [...objects, record]);
  }
  delete next.work_order;
  const detail = `${issue} 承認済みの依頼全体を満たすように一括で解決してください。`;
  const transition = await repair(deps, next, pinned, detail, record, signal);
  const { change } = transition;
  return { ...transition, change: { ...change, objects: [...(change.objects ?? []), ...objects] } };
}

/** Replaces the parts by their merged work. */
function merge(
  work: Work,
  draft: Gathered['draft'],
  summary: string,
): { next: Task; objects: StoredObject[]; record: StoredObject } {
  const { next, objects } = received(work);
  delete next.parts;
  return { next, objects, record: checkpoint(next, work.attempt.spec.id, draft, summary) };
}
