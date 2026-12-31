import { newId } from '@sacty/contracts/digest';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { validOrder } from '@sacty/domain/policy';
import { pendingParts, validParts } from '@sacty/domain/task';

import { gather, readBase } from '../content.js';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import { beginPlan, checkpoint } from '../transitions.js';
import { answerKey, remember } from './answers.js';
import { renew, type Operation, type Outcome } from './operation.js';

/**
 * Divides the remaining work again. The approved proposal and the criteria stay
 * as they are, and work that is already finished is kept as an unverified draft.
 */
export async function replan(
  deps: Pick<Dependencies, 'tasks'>,
  { task, next, action }: Operation,
): Promise<Outcome> {
  const { note = '' } = action;
  const objects = await keepFinishedWork(deps, task, next);
  remember(next, answerKey('plan', task), '作業の進め方を変更する理由', note);
  // The request has to outlive the new plan, which can end with a question.
  if ((next.guidance ?? '') === '') next.guidance = note;
  beginPlan(next, note);
  if (!validOrder(next.work_order, 'replan')) {
    throw new ApplicationError('invalid', '理由に使えない文字があります。通常の文章で入力してください');
  }
  next.state = 'queued';
  renew(next);
  return { detail: '残作業の分担を見直します', objects };
}

/** Work that was interrupted stays in its private directory and is not part of the draft. */
async function keepFinishedWork(
  deps: Pick<Dependencies, 'tasks'>,
  task: Task,
  next: Task,
): Promise<StoredObject[]> {
  const { parts = [] } = task;
  if (parts.length === 0) return [];
  if (!validParts(task)) throw new ApplicationError('snapshot');
  if (pendingParts(task).length === parts.length) return [];
  const { draft, issue, summary } = await gather(deps, task, await readBase(deps, task));
  return [checkpoint(next, newId(), draft, `${issue} ${summary}`)];
}
