import type { Result } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { formatter } from '@sacty/domain/project';
import { canEscalate } from '@sacty/domain/task';
import { compare } from '@sacty/domain/worktree';

import { takeOriginals } from '../content.js';
import { ApplicationError } from '../errors.js';
import { beginPlan, checkpoint, finish, problem, type Transition } from '../transitions.js';
import { currentVersion } from '../versions.js';
import {
  acceptChange,
  applyEdits,
  type CandidateDependencies,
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
  const { task, pinned } = turn;
  const { question = '', dependency = '', formatting } = result;
  const divided = task.active?.part !== undefined || (task.parts ?? []).length > 0;
  if (question !== '') {
    if (divided || !canEscalate(task)) {
      throw new ApplicationError('invalid', '利用者の選択は単独の実装を始める前にだけ確認できます');
    }
    return askPerson(task, question);
  }
  if (dependency !== '' && !canEscalate(task)) {
    throw new ApplicationError('invalid', '同じ作業の再計画を重ねることはできません');
  }

  const work = await openWork(deps, turn, result);
  if (
    formatting !== undefined &&
    (task.environment === undefined || formatter(pinned, work.accepted) === undefined)
  ) {
    throw new ApplicationError('invalid', '未指定の整形処理を受信しました');
  }
  signal?.throwIfAborted();
  if (divided) return acceptPart(deps, work, signal);
  return dependency === '' ? acceptChange(deps, work, signal) : reportDependency(work, dependency);
}

/** Confirms the originals that every check of the reply relies on. */
async function openWork(deps: CandidateDependencies, turn: Turn, result: Result): Promise<Work> {
  const { task, pinned } = turn;
  const attempt = activeAttempt(task);
  const accepted = task.candidate === undefined ? {} : (await currentVersion(deps, task)).delta;
  return { turn, attempt, result, accepted, ...(await takeOriginals(deps, task, pinned, result)) };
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
