import type { Comparison } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { BehaviorRun, Candidate, Task } from '@sacty/contracts/task';
import { BehaviorStatus } from '@sacty/contracts/task';

import { validSample } from '../job.js';
import { amendmentRevision, amendmentTarget } from '../policy.js';

/** What a run is bound to. */
export type MeasuredTask = Pick<
  Task,
  'id' | 'base' | 'pin_digest' | 'amendments' | 'candidate' | 'check_seal' | 'verifications' | 'behavior'
>;

function bindingOf(task: MeasuredTask, candidate: Candidate): string {
  return digest([
    task.id,
    task.base,
    task.pin_digest ?? '',
    amendmentTarget(task.amendments, candidate.digest),
    candidate.id,
    task.check_seal ?? '',
    task.verifications?.at(-1)?.id ?? '',
  ]);
}

/**
 * The run that measures the current candidate. Only the operation carries over
 * from the previous run, and only under the same criteria and environment.
 * Neither an earlier reading nor an earlier judgment can pass a new candidate.
 */
export function startRun(
  task: MeasuredTask,
  criteria: readonly string[],
  comparison: Comparison,
  image: string,
): BehaviorRun {
  const { candidate } = task;
  if (candidate === undefined) throw new Error('比較する候補がありません');
  const scope = digest([
    task.id,
    task.base,
    task.pin_digest ?? '',
    amendmentRevision(task.amendments),
    criteria,
    comparison,
    image,
  ]);
  const run: BehaviorRun = {
    candidate_id: candidate.id,
    digest: candidate.digest,
    scope,
    binding: bindingOf(task, candidate),
    image,
  };
  const previous = task.behavior?.at(-1);
  if (previous === undefined) return run;
  run.previous_id = previous.id;
  if (previous.scope === scope && previous.input !== undefined) {
    run.probe_id = previous.probe_id;
    run.summary = previous.summary;
    run.input = previous.input;
  }
  return run;
}

/** Reports whether an unfinished run still measures what `initial`, from startRun, would measure now. */
export function resumable(run: BehaviorRun, initial: BehaviorRun): boolean {
  if (run.id === undefined) return digest(run) === digest(initial);
  return run.status === undefined && fixedPart(run) === fixedPart(initial);
}

function fixedPart({ previous_id, candidate_id, digest: version, scope, binding, image }: BehaviorRun): string {
  return digest({ previous_id, candidate_id, version, scope, binding, image });
}

/** Reports a history without a missing, repeated or reordered run. */
export function linkedRuns(runs: readonly BehaviorRun[]): boolean {
  return runs.every((run, i) => run.id !== undefined && run.previous_id === runs[i - 1]?.id);
}

/**
 * The finished run of the current candidate. It leaves out historical runs,
 * including those that a new verification or other criteria made obsolete for
 * the same source. The caller also requires a verified candidate.
 */
export function currentRun(task: MeasuredTask & Pick<Task, 'measuring'>): BehaviorRun | undefined {
  const { candidate, measuring } = task;
  const run = task.behavior?.at(-1);
  if (run === undefined || candidate === undefined || measuring !== undefined) return undefined;
  const bound =
    run.candidate_id === candidate.id &&
    run.digest === candidate.digest &&
    run.binding === bindingOf(task, candidate);
  return bound && complete(run) ? run : undefined;
}

function complete({ status, input, before, after }: BehaviorRun): boolean {
  if (status === undefined) return false;
  if (status === BehaviorStatus.skipped || status === BehaviorStatus.noInput) {
    return input === undefined && before === undefined && after === undefined;
  }
  return before !== undefined && after !== undefined && validSample(before) && validSample(after);
}
