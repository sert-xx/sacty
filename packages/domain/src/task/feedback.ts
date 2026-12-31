import type { DecisionRecord } from '@sacty/contracts/policy';
import type { Feedback, FeedbackMode, Recollection, State, Task } from '@sacty/contracts/task';

import { decisionRef } from '../policy.js';

const busy: ReadonlySet<State> = new Set(['queued', 'running', 'stopping', 'cleaning', 'publishing']);

/** The name by which people cite one check of a verification. The number is one-based. */
export function checkRef(revision: number, number: number): string {
  return `check-${revision}-${number}`;
}

function latestFeedback(task: Task, ref: string): Feedback | undefined {
  return task.feedback?.findLast((entry) => entry.ref === ref);
}

/** Whether a person has stopped the use of a record. The record itself never changes. */
export function withdrawn(task: Task, ref: string): boolean {
  const mode = latestFeedback(task, ref)?.mode;
  return mode === 'withdraw' || mode === 'reject';
}

/**
 * Whether a person has rejected a decision, or another pass of the same content
 * under the same criteria. A reply without an edit leads to several passes of
 * one change, and it makes no difference which of them the person has opened.
 */
export function overruled(task: Task, record: DecisionRecord): boolean {
  const { digest, conditions_revision: conditions, id, judgment } = record;
  return (task.decisions ?? []).some((other, i) => {
    const same = other.digest === digest && other.conditions_revision === conditions;
    const concerned = other.id === id || (judgment.verdict === 'pass' && same);
    return concerned && withdrawn(task, decisionRef(i + 1));
  });
}

/** The assessments that a person can add to a record now. */
export function feedbackActions(
  task: Task,
  entry: Pick<Recollection, 'ref' | 'kind' | 'exit' | 'diagnostic' | 'truncated'>,
): FeedbackMode[] {
  const working = task.active !== undefined || (task.peers ?? []).length > 0 || busy.has(task.state);
  if (working || task.page_pending !== undefined) return [];
  if (withdrawn(task, entry.ref)) return ['clear'];
  if (latestFeedback(task, entry.ref)?.mode === 'watch') return ['clear', 'withdraw'];
  if (entry.kind === 'decision') {
    const record = task.decisions?.find((_, i) => decisionRef(i + 1) === entry.ref);
    return record?.judgment.verdict === 'pass' ? ['reject'] : [];
  }
  if ((entry.exit ?? 0) === 0) return [];
  // Only a complete and identified output can be found again in another task.
  const comparable = (entry.diagnostic ?? '') !== '' && entry.truncated !== true;
  return comparable ? ['watch', 'withdraw'] : ['withdraw'];
}

/**
 * Hides what people added after a decision. A later rejection changes the next
 * step, not the question that this decision was asked.
 */
export function asOf(task: Task, { revision = 0 }: DecisionRecord): Task {
  return { ...task, feedback: (task.feedback ?? []).filter((entry) => entry.revision < revision) };
}

/**
 * The number of the last rejected decision, or zero. Only a pass can be
 * rejected, and its approval presents every withdrawal made so far. The
 * rejection therefore voids all of them.
 */
export function rejectedThrough(task: Task): number {
  return (task.decisions ?? []).findLastIndex((_, i) => withdrawn(task, decisionRef(i + 1))) + 1;
}
