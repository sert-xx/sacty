import type { Output, Task } from '@sacty/contracts/task';

import { amendmentRevision } from '../policy.js';

/** The last result of the task. */
export function latest({ outputs }: Task): Output | undefined {
  return outputs?.at(-1);
}

/** Whether a person has stopped or rejected the trial of the current version. */
export function stopped(task: Task): boolean {
  const output = latest(task);
  return output?.kind === 'trial' && output.withdrawn === true;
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

/** The content of a trial. Every trial follows a verification of its version. */
function contentOf({ verifications = [] }: Task, trial: Output): string | undefined {
  const delivered = deliveredAt(trial);
  return verifications.findLast(({ revision }) => revision <= delivered)?.digest;
}

/** The revision of the criteria that a trial was judged under. */
function conditionsOf({ amendments = [] }: Task, trial: Output): number {
  const delivered = deliveredAt(trial);
  return amendmentRevision(amendments.filter(({ revision }) => revision < delivered));
}

/**
 * A trial together with every other one of the same content under the same
 * criteria. A reply without an edit leads to another trial of the same change,
 * so what a person says about the change has to reach all of them. Any other
 * result stands alone, and so does a trial of unknown content.
 */
export function sameTrials(task: Task, trial: Output): Output[] {
  const content = trial.kind === 'trial' ? contentOf(task, trial) : undefined;
  const conditions = conditionsOf(task, trial);
  const same = (other: Output): boolean =>
    content !== undefined &&
    other.kind === 'trial' &&
    contentOf(task, other) === content &&
    conditionsOf(task, other) === conditions;
  return (task.outputs ?? []).filter((other) => other.ref === trial.ref || same(other));
}

/**
 * The last trial of this content under the current criteria, if a person has
 * stopped or rejected it. A new candidate, another version in between or a new
 * judgment does not lift that. A stopped trial of unknown content stays stopped.
 */
export function halted(task: Task, digest: string): Output | undefined {
  const { outputs = [], amendments } = task;
  const current = amendmentRevision(amendments);
  for (const output of outputs.toReversed()) {
    if (output.kind !== 'trial' || conditionsOf(task, output) !== current) continue;
    const content = contentOf(task, output);
    if (output.withdrawn === true && (content === undefined || content === digest)) return output;
    if (content === digest) return undefined;
  }
  return undefined;
}

/**
 * The trial of the published version that an automatic repair goes on from, until the
 * repair is in the same pull request. Undefined once a person has ordered a revision
 * since that trial, because they have then decided themselves how to go on.
 */
export function repairedTrial(task: Task): Output | undefined {
  const { outputs = [], pr_head: head, pr_previous: previous, pr_repairs: repairs, sent_back: requests } = task;
  const repair = repairs?.at(-1);
  if (repair === undefined || previous === undefined || head !== undefined) return undefined;
  const trial = outputs.findLast(
    (output) =>
      output.kind === 'trial' &&
      contentOf(task, output) === repair.digest &&
      conditionsOf(task, output) === repair.conditions_revision,
  );
  if (trial === undefined) return undefined;
  return (requests?.at(-1)?.revision ?? 0) > deliveredAt(trial) ? undefined : trial;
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
