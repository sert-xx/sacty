import { type Environment, maxChecks } from '@sacty/contracts/config';
import type { Pinned, PinnedProject, Task } from '@sacty/contracts/task';

import { validateChecks } from '../job/commands.js';
import { inSources } from '../job/paths.js';
import { includes, same } from './compare.js';
import { inspectionCommands, recordedCommand } from './inspection.js';

export interface CheckPlan {
  checks: string[][];
  /**
   * The registered command at each position, as a verification stores it.
   * Absent if only mandatory checks run, whose position is their number.
   */
  order?: number[];
}

/**
 * Adds the conditional checks for the changed paths. The mandatory checks stay
 * in front. A conditional check is numbered by its rule, so that it can be
 * recognized in another version for which other rules apply.
 */
export function candidateChecks(
  { checks_on_change: rules = [] }: Pick<Environment, 'checks_on_change'>,
  always: readonly string[][],
  paths: readonly string[],
): CheckPlan {
  const checks = [...always];
  const order = [...always.keys()];
  for (const [index, rule] of rules.entries()) {
    if (!paths.some((path) => inSources(path, rule.paths))) continue;
    checks.push(rule.command);
    order.push(-index - 1);
  }
  return checks.length > always.length ? { checks, order } : { checks };
}

/**
 * The checks that the next verification of a task has to run: on the unchanged
 * base, on the current version, or as an inspection. The paths of the version
 * must come from its confirmed original, because they select the checks.
 */
export function changeChecks({ candidate, inspecting }: Task, { environment, project }: Pinned): CheckPlan {
  if (inspecting) return { checks: inspectionCommands(project) };
  if (candidate === undefined || environment === undefined) return { checks: project.checks };
  return candidateChecks(environment, project.checks, candidate.paths);
}

/**
 * Whether the recorded checks are exactly the planned ones. It says nothing
 * about their success or the version they ran on.
 */
export function coversPlan(task: Task, pinned: Pinned): boolean {
  const recorded = (task.checks ?? []).map(({ command }) => command);
  const planned = changeChecks(task, pinned).checks;
  return same(
    recorded,
    planned.map((command, index) => recordedCommand(pinned.project, index, command)),
  );
}

/**
 * Takes over the checks that the operator has added since intake, so that the
 * same version can be verified again. Nothing else may differ. The current
 * project comes from `currentGrant`, which includes the environment. Pass the
 * fixed environment as well, because its conditional checks run in addition.
 */
export function extendChecks(
  pinned: PinnedProject,
  current: PinnedProject,
  { checks_on_change: rules = [] }: Pick<Environment, 'checks_on_change'> = {},
): PinnedProject {
  const { checks } = current;
  validateChecks(checks);
  const kept = pinned.checks.length;
  if (checks.length <= kept || !same(checks.slice(0, kept), pinned.checks)) {
    throw new Error('既存の検証は順番も変えずに残し、設定の末尾に新しい検証を追加してください');
  }
  const conditional = rules.map(({ command }) => command);
  const known = (index: number): string[][] => [...checks.slice(0, index), ...conditional];
  if (checks.some((command, index) => index >= kept && includes(known(index), command))) {
    throw new Error('同じ検証は追加できません。作業環境の checks_on_change にある検証も追加できません');
  }
  // As in the settings, every conditional check counts, because a later version can select it.
  if (checks.length + conditional.length > maxChecks) {
    throw new Error(
      `検証は、作業環境の checks_on_change も含めて${maxChecks}件までです。追加する検証を減らしてください`,
    );
  }
  const extended = { ...pinned, checks };
  // This choice was made at intake and grants nothing.
  if (!same({ ...current, carry_corrections: pinned.carry_corrections }, extended)) {
    throw new Error('プロジェクトの対象変更は再検証に含められません。新しい依頼を作成してください');
  }
  return extended;
}
