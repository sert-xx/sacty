import type { Result } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { formatter } from '@sacty/domain/project';
import { canEscalate, orchestrated, shorten } from '@sacty/domain/task';
import { compare } from '@sacty/domain/worktree';

import { startingPoint, takeOriginals } from '../content.js';
import { ApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import { beginPlan, checkpoint, finish, problem, type Transition } from '../transitions.js';
import { currentVersion } from '../versions.js';
import {
  acceptChange,
  applyEdits,
  type CandidateDependencies,
  editedFiles,
  received,
  scopeProblem,
  type Work,
} from './candidate.js';
import { acceptPart } from './parts.js';
import { activeAttempt, type Turn } from './turn.js';

/** Accepts the reply of an author: a question, a part, a dependency or a change. */
export async function acceptImplementation(
  deps: CandidateDependencies,
  turn: Turn,
  result: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task } = turn;
  const { question = '', dependency = '' } = result;
  const divided = isDivided(task);
  if (question !== '') {
    if (divided || !canEscalate(task)) {
      throw new ApplicationError('invalid', '利用者の選択は単独の実装を始める前にだけ確認できます');
    }
    return askPerson(task, question);
  }
  if (dependency !== '' && !canEscalate(task)) {
    throw new ApplicationError('invalid', '同じ作業の再計画を重ねることはできません');
  }

  const work = await openWork(deps, turn, result, signal);
  if (divided) return acceptPart(deps, work, signal);
  return dependency === '' ? acceptChange(deps, work, signal) : reportDependency(work, dependency);
}

/**
 * Keeps what an author has done before unmet work stopped it. It is unverified
 * and never becomes a version by itself. The next author continues from it. A
 * part counts as finished with an open dependency, so the rest of the work is
 * planned again with the answer. `turn.task` already has the record that stops
 * the task.
 */
export async function keepUnfinished(
  deps: CandidateDependencies,
  turn: Turn,
  result: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task } = turn;
  const { changes = {}, summary = '', unmet = [] } = result;
  const work = await openWork(deps, turn, result, signal);
  if (isDivided(task)) {
    const open = unmet.map(({ feature, remaining }) => `「${feature}」${remaining}`).join(' / ');
    const dependency = shorten(`実施できなかった作業があります。${open}`, 240);
    return acceptPart(deps, { ...work, result: { ...result, dependency } }, signal);
  }

  const event = { kind: 'unmet', detail: summary };
  // An answer ends the judgment that has chosen another start, so that start is kept as well.
  if (Object.keys(changes).length === 0 && startingPoint(task) === undefined) {
    return finish(structuredClone(task), 'queued', event);
  }
  const edited = await editedFiles(deps, work);
  if ('problem' in edited) return problem(task, edited.problem);

  const { next, objects } = received(work);
  const { id } = work.attempt.spec;
  const delta = compare(work.base, edited.files);
  // Reviewers have no stage that continues a draft. For them, it only stays on record.
  if (!orchestrated(task)) return finish(next, 'queued', event, [...objects, evidence(`merge/${id}`, delta)]);
  next.auto_planned = true;
  const draft = checkpoint(next, id, delta, [task.merge?.summary, summary].filter(Boolean).join(' / '));
  return finish(next, 'queued', event, [...objects, draft]);
}

function isDivided({ active, parts = [] }: Task): boolean {
  return active?.part !== undefined || parts.length > 0;
}

/** Confirms the originals that every check of the reply relies on, and that the formatter was requested. */
async function openWork(
  deps: CandidateDependencies,
  turn: Turn,
  result: Result,
  signal: AbortSignal | undefined,
): Promise<Work> {
  const { task, pinned } = turn;
  const attempt = activeAttempt(task);
  const accepted = task.candidate === undefined ? {} : (await currentVersion(deps, task)).delta;
  const originals = await takeOriginals(deps, task, pinned, result);
  if (
    result.formatting !== undefined &&
    (task.environment === undefined || formatter(pinned, accepted) === undefined)
  ) {
    throw new ApplicationError('invalid', '未指定の整形処理を受信しました');
  }
  signal?.throwIfAborted();
  return { turn, attempt, result, accepted, ...originals };
}

/** Stops for a choice that only the person can make. No later schedule may decide it instead. */
function askPerson(task: Task, question: string): Transition {
  const next = structuredClone(task);
  next.auto_planned = true;
  next.retries = 0;
  next.problem = { code: 'planning_question', message: question };
  return finish(next, 'blocked', { kind: 'planning_question', detail: question });
}

/** Keeps the unfinished work of a single author and has the rest of it planned, once for each task. */
function reportDependency(work: Work, dependency: string): Transition {
  const { turn, attempt, result, base } = work;
  const { changes = {}, summary = '' } = result;
  const outside = scopeProblem(work, changes);
  if (outside !== undefined) return problem(turn.task, outside);
  // Nothing has been accepted before, so the work started from the base.
  const edited = applyEdits(base, changes, '担当が報告した途中の変更を復元できません。');
  if ('problem' in edited) return problem(turn.task, edited.problem);

  const { next, objects } = received(work);
  const draft = checkpoint(next, attempt.spec.id, compare(base, edited.files), summary);
  next.auto_planned = true;
  beginPlan(next, dependency);
  return finish(next, 'queued', { kind: 'dependency', detail: dependency }, [...objects, draft]);
}
