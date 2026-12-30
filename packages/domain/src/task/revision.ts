import type { Output, Task } from '@sacty/contracts/task';

import { amendmentRevision } from '../policy.js';

/** The last result of the task. */
export function latest({ outputs }: Task): Output | undefined {
  return outputs?.at(-1);
}

/**
 * Whether the author still owes a reply to the last request of a person, on the
 * version it names and under the criteria it was made. Another version and an
 * accepted reply without an edit both settle it.
 */
export function awaited({ sent_back, candidate, amendments }: Task): boolean {
  const last = sent_back?.at(-1);
  if (last === undefined || last.candidate_id !== candidate?.id) return false;
  return last.revision > Math.max(candidate.kept ?? 0, amendmentRevision(amendments));
}

/** Whether a person asked to revise this content under the current criteria. */
export function sentBack({ sent_back = [], amendments }: Task, digest: string): boolean {
  const amended = amendmentRevision(amendments);
  return sent_back.some((request) => request.digest === digest && request.revision > amended);
}

/** The task revision that delivered an output, from its "task@revision". */
function deliveredAt({ ref }: Output): number {
  return Number(ref.slice(ref.lastIndexOf('@') + 1));
}

/**
 * The last trial of this content under the current criteria, if a person has
 * stopped or rejected it. A new candidate, another version in between or a new
 * judgment does not lift that. A stopped trial of unknown content stays stopped.
 */
export function halted(task: Task, digest: string): Output | undefined {
  const { outputs = [], verifications = [], amendments } = task;
  const amended = amendmentRevision(amendments);
  for (const output of outputs.toReversed()) {
    const delivered = deliveredAt(output);
    if (output.kind !== 'trial' || delivered <= amended) continue;
    // Every trial follows a verification of its version.
    const content = verifications.findLast(({ revision }) => revision <= delivered)?.digest;
    if (output.withdrawn === true && (content === undefined || content === digest)) return output;
    if (content === digest) return undefined;
  }
  return undefined;
}

/**
 * Whether the last decision on this version asked for a check that only the
 * operator can add. What people say later does not answer that, so the decision
 * need not be current.
 */
export function lacksCheck({ decisions, candidate, amendments }: Task): boolean {
  const last = decisions?.at(-1);
  return (
    last?.judgment.verdict === 'needs_check' &&
    last.candidate_id === candidate?.id &&
    (last.conditions_revision ?? 0) === amendmentRevision(amendments)
  );
}
