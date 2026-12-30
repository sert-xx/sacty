import type { Amendment } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';
import { applyAmendments } from '@sacty/domain/policy';
import { criteria, currentDigest, originalCriteria, target, verified } from '@sacty/domain/task';

import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { clearObservations } from '../transitions.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

const directRepair =
  '訂正後の条件を満たす最小の修正を行ってください。すでに満たす場合は変更せず根拠を説明してください。';

/**
 * Replaces or adds one criterion. The scope, the approved proposal and the
 * number of automatic repairs stay as they are. Earlier judgments remain on
 * record, but none of them applies to the new criteria.
 */
export function amend({ task, next, action }: Operation): Outcome {
  const { criterion = '', replace, implement_if_needed: ifNeeded, implement_now: now } = action;
  const change = amendmentOf(task, criterion, replace);
  const amendments = [...(task.amendments ?? []), change];
  checkInput(() => applyAmendments(amendments, originalCriteria(task)));

  // Someone may pause a revision before the author submits it. Checking the
  // previous version cannot fulfil that request.
  const pending =
    (task.stage === 'implement' || task.stage === 'replan') &&
    ((task.guidance ?? '') !== '' || task.work_order !== undefined);
  if ((ifNeeded || now) && (pending || !verified(task))) {
    throw new ApplicationError(
      'action',
      '検証に成功した差分があり、未着手の修正指示がないときだけ実装を同時に依頼できます',
    );
  }

  next.amendments = amendments;
  clearObservations(next);
  // Unfinished work was made for the earlier criteria.
  clear(next, 'work_order', 'merge', 'parts', 'repair', 'amend_request', 'tried');
  if (task.candidate !== undefined) next.tried = [currentDigest(task)];
  if (ifNeeded) next.amend_request = target(next);
  if (now || (pending && (task.direct_amendment ?? '') !== '')) {
    next.direct_amendment = target(next);
    next.guidance = directRepair;
    enqueue(next, 'implement');
  } else {
    if (!pending) clear(next, 'guidance');
    enqueue(next, stageAfter(task, pending));
  }

  const { revision, number, before, after } = change;
  let detail =
    before === undefined
      ? `条件 ${number} を追加しました。${after}`
      : `条件 ${number} を変更しました。${before} → ${after}`;
  if (ifNeeded) detail += '。必要ならこの条件での実装を1回依頼';
  if (now) detail += '。先に実装を1回依頼';
  return { detail, objects: [evidence(`amendment/${revision}`, change)] };
}

function amendmentOf(task: Task, after: string, replace: number | undefined): Amendment {
  const current = criteria(task);
  const revision = task.revision + 1;
  if (replace === undefined) return { revision, number: current.length + 1, after };
  if (replace > current.length) {
    throw new ApplicationError('invalid', '差し替える条件の番号を、現在の条件から選んでください');
  }
  return { revision, number: replace, before: current[replace - 1], after };
}

/** The first stage whose result depends on the criteria. Successful checks still apply. */
function stageAfter(task: Task, pending: boolean): Task['stage'] {
  // Nothing can run before the environment has been chosen.
  if (task.stage === 'choose') return 'choose';
  if (task.candidate === undefined || pending) return 'implement';
  return verified(task) ? 'observe' : 'verify';
}
