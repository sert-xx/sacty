import type { Task, Withdrawal } from '@sacty/contracts/task';

import { adoptedProblems, withdrawnProblems } from '../policy.js';
import { asOf, rejectedThrough } from './feedback.js';
import { currentJudgment } from './judgment.js';
import { shorten } from './text.js';

/**
 * The problems that were adopted before the current judgment and that decisions
 * later withdrew, newest first. Such a problem is not asked about again, so the
 * last decision alone would hide a withdrawal made before another repair.
 *
 * The texts can quote private material. Never publish them.
 */
export function withdrawals(task: Task): Withdrawal[] {
  const { decisions = [], pr_repairs: repairs = [] } = task;
  const last = decisions.at(-1);
  if (last === undefined || currentJudgment(task) === undefined) return [];
  // The judgment can be older than a rejection. What it relied on stays visible
  // and is marked, because nobody has checked that problem again.
  const rejected = rejectedThrough(task);
  const problems = adoptedProblems(decisions, rejectedThrough(asOf(task, last)), repairs);
  return withdrawnProblems(problems).map(({ decision, number, pull, withdrawn, fix, reason }) => {
    const adopting = pull === undefined ? decisions[decision - 1] : repairs[pull - 1];
    const retracting = decisions[withdrawn - 1];
    const amended = (adopting.conditions_revision ?? 0) !== (retracting.conditions_revision ?? 0);
    return {
      decision: withdrawn,
      digest: retracting.digest,
      ...(pull === undefined && { from: decision }),
      item: number,
      example: quotation(fix.example),
      expected: quotation(fix.expected),
      basis: fix.basis,
      source: quotation(fix.source),
      ...(amended && { amended }),
      reason: quotation(reason),
      ...(withdrawn <= rejected && { rejected: true }),
    };
  });
}

/** Valid records fit into one line. A damaged one must not forge another line or hide its text. */
function quotation(text: string): string {
  const line = text.replace(/[\n\r\t\u2028\u2029]/g, ' ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd');
  return shorten(line, 240);
}
