import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { Baseline, Pinned, Task } from '@sacty/contracts/task';

import { validCheck } from '../job/commands.js';
import { same } from './compare.js';
import { isImmutable } from './image.js';
import { inspectionEvidence } from './inspection.js';
import { sourceOf } from './scope.js';

/** Whether the active verification runs on the unchanged base. */
export function preflight({ candidate, environment, inspecting, stage }: Task): boolean {
  return environment?.checking === true && stage === 'verify' && candidate === undefined && !inspecting;
}

/** Changes with everything that can influence the checks on the base. */
export function baselineKey({ base, context_digest, input }: Task, pinned: Pinned): string {
  const { backend, environment, project } = pinned;
  return digest({
    kind: 'baseline-1',
    project: input.project,
    base,
    source: sourceOf(project),
    checks: project.checks,
    backend_name: input.backend,
    backend,
    environment_name: input.environment,
    environment,
    context_digest,
  });
}

/**
 * Whether an earlier baseline may replace the checks of this task at all. A tag
 * can name other content by now, and an inspection hides which command ran.
 */
export function canReuseBaseline({ environment }: Task, { project }: Pinned): boolean {
  const image = environment?.resolved;
  return image !== undefined && isImmutable(image) && (project.inspections ?? []).length === 0;
}

/** Whether the baseline that an earlier task has stored holds for this task. */
export function provesBaseline(task: Task, pinned: Pinned, earlier: Task, proof: Baseline): boolean {
  const required = pinned.project.checks;
  return (
    canReuseBaseline(task, pinned) &&
    earlier.environment !== undefined &&
    earlier.input.project === task.input.project &&
    earlier.base === task.base &&
    proof.owner === earlier.id &&
    proof.key === baselineKey(task, pinned) &&
    proof.passed &&
    required.length > 0 &&
    proof.checks.length === required.length &&
    proof.checks.every(
      (check, index) => validCheck(check) && check.exit === 0 && same(check.command, required[index]),
    )
  );
}

/**
 * Records the checks on the base. A failure is a valid result, because the
 * change may repair it. Rule out `unprepared` checks first, which never ran, and
 * see `doubtOnBase` for a failure that the environment may have caused.
 */
export function createBaseline(task: Task, pinned: Pinned, checks: readonly Check[]): Baseline {
  const { project } = pinned;
  const last = checks.length - 1;
  if (last < 0 || checks.length > project.checks.length) {
    throw new Error('準備の検証記録が不足しています');
  }
  // The first failure ends the run, so only the last check can have failed.
  const expected = (check: Check, index: number): boolean =>
    validCheck(check) && same(check.command, project.checks[index]) && (check.exit === 0 || index === last);
  if (!checks.every(expected)) throw new Error('準備の検証内容が一致しません');
  const passed = checks[last].exit === 0;
  if (passed && checks.length !== project.checks.length) {
    throw new Error('準備の検証が完了していません');
  }
  return {
    owner: task.id,
    key: baselineKey(task, pinned),
    checks: checks.map((check, index) => inspectionEvidence(project, index, check) ?? check),
    passed,
  };
}
