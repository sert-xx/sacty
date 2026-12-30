import type { Check } from '@sacty/contracts/job';
import type { Pinned, Task, Verification } from '@sacty/contracts/task';

import { inSources } from '../job/paths.js';
import { lookup } from '../policy/shape.js';
import { same } from '../project/compare.js';
import { conflictingNeeds } from '../project/decision.js';
import { inspectionEvidence } from '../project/inspection.js';
import { commandTools } from '../project/tools.js';
import { definitionFile, type PlaceConflict } from './places.js';
import { failureDiagnostic, orderKey, orderNumber, sameSetup } from './runs.js';

/**
 * What a shell, npm and sacty-npm answer if they cannot find a program. It is
 * only a convention, and a check can also return it by itself. So it never
 * passes a check, and a person can always go on.
 */
const notFound = 127;

/** A failure on the base that the environment may have caused. */
export interface BaseDoubt {
  /** The one-based number of the failed check. */
  number: number;
  exit: number;
  /** Whether the check did not find a program. */
  missing: boolean;
  /** What the project needs and the operator has not stated about the environment. */
  unconfirmed: string[];
  /** The versions that the project states and that the listed tools are known not to meet. */
  conflicts: string[];
}

/**
 * Whether a failure on the base leaves open if the environment is the cause: a
 * program was not found, or the operator has not listed any tools and the survey
 * names needs that are unconfirmed for this reason. The output is never read,
 * because the same cause can show there in any way. A known conflict alone holds
 * nothing, see `conflictsOnBase`. Takes the checks as they were returned, before
 * any redaction.
 */
export function doubtOnBase(
  task: Pick<Task, 'environment'>,
  pinned: Pick<Pinned, 'environment' | 'project'>,
  checks: readonly Check[],
): BaseDoubt | undefined {
  const last = failureOnBase(pinned, checks);
  if (last === undefined) return undefined;
  const { exit } = last;
  const missing = exit === notFound;
  const { environment: preparation } = task;
  const { environment } = pinned;
  const unlisted = environment !== undefined && environment.tools === undefined;
  const unconfirmed =
    unlisted && preparation !== undefined
      ? (lookup(preparation.survey.unknown ?? {}, preparation.name) ?? [])
      : [];
  if (!missing && unconfirmed.length === 0) return undefined;
  const conflicts = conflictsWith(task, pinned, last);
  return { number: checks.length, exit, missing, unconfirmed, conflicts };
}

/**
 * The versions that the listed tools are known not to meet, if the base has
 * failed in a check that may need them. This is only a hint for a person,
 * because nothing has to connect them with the failure.
 */
export function conflictsOnBase(
  task: Pick<Task, 'environment'>,
  pinned: Pick<Pinned, 'environment' | 'project'>,
  checks: readonly Check[],
): string[] {
  const last = failureOnBase(pinned, checks);
  return last === undefined ? [] : conflictsWith(task, pinned, last);
}

function failureOnBase({ project }: Pick<Pinned, 'project'>, checks: readonly Check[]): Check | undefined {
  // The first failure ends the run, so only the last check can have failed.
  const last = checks.at(-1);
  if (last === undefined || last.exit === 0) return undefined;
  // An inspection that reports a difference has worked.
  const difference = last.exit === 1 && inspectionEvidence(project, checks.length - 1, last) !== undefined;
  return difference ? undefined : last;
}

/**
 * A tool that the list leaves out counts as absent. An environment without a
 * list has no conflicts, and neither has a need without a version or one that
 * only the CI states.
 */
function conflictsWith(
  { environment: preparation }: Pick<Task, 'environment'>,
  { environment }: Pick<Pinned, 'environment'>,
  { command }: Check,
): string[] {
  // Every program behind a traced command is known, so a need for another tool does not matter to it.
  const { tools, traced } = commandTools(command, () => undefined);
  const needs = (preparation?.survey.needs ?? []).filter(
    (need) => definitionFile(need) !== undefined && (!traced || tools.includes(need.tool)),
  );
  return conflictingNeeds(environment?.tools, needs);
}

/**
 * The one-based numbers of the checks of a version that did not find a program,
 * unless the same command has passed in this image before: on the base or on an
 * earlier version. In that case the change is the cause, and its author can
 * repair it. `run` describes the checks as they are recorded.
 */
export function missingPrograms(task: Task, run: Verification, checks: readonly Check[]): number[] {
  return checks.flatMap((check, index) => {
    if (check.exit !== notFound) return [];
    const key = orderKey(run.check_order, index);
    return checkOnBase(task, key, check)?.exit === 0 || passedEarlier(task, run, key) ? [] : [index + 1];
  });
}

/**
 * The one-based numbers of the failures that the change has left as they were:
 * the base failed in the same way, and the command has never passed in this
 * image. The cause can be the image as well as a defect that is still there.
 * This tells neither, but another repair would start from the same facts. Leave
 * out checks whose output is hidden, because all of their failures look equal.
 */
export function unaffectedFailures(task: Task, run: Verification, checks: readonly Check[]): number[] {
  return checks.flatMap((check, index) => {
    if (check.exit === 0) return [];
    const key = orderKey(run.check_order, index);
    const before = checkOnBase(task, key, check);
    if (before === undefined || !sameFailure(before, check)) return [];
    return passedEarlier(task, run, key) ? [] : [index + 1];
  });
}

/**
 * The conflicts that may explain every failure of a version. Empty as soon as an
 * author may repair one of them: a check that always runs, one that has passed in
 * this image before, or one that also covers files without a conflict. The same
 * holds if the change edits the stated version, or if the command does not show
 * that it uses the tool. The base never runs a conditional check, so nothing
 * tells the version from a defect of the change.
 */
export function versionDoubts(
  task: Task,
  { environment }: Pick<Pinned, 'environment'>,
  run: Verification,
  checks: readonly Check[],
  conflicts: readonly PlaceConflict[],
): PlaceConflict[] {
  const { checks_on_change: rules = [] } = environment ?? {};
  const changed = task.candidate?.paths ?? [];
  const causes = checks.flatMap(({ exit }, index): PlaceConflict[][] => {
    if (exit === 0) return [];
    const key = orderKey(run.check_order, index);
    const rule = key < 0 ? rules[-key - 1] : undefined;
    if (rule === undefined || passedEarlier(task, run, key)) return [[]];
    const covered = changed.filter((path) => inSources(path, rule.paths));
    const { tools } = commandTools(rule.command, () => undefined);
    const possible = conflicts.filter(
      ({ edited, paths, tool }) =>
        !edited && tools.includes(tool) && paths.some((path) => covered.includes(path)),
    );
    const explained = covered.every((path) => possible.some(({ paths }) => paths.includes(path)));
    return [explained ? possible : []];
  });
  return causes.some((possible) => possible.length === 0) ? [] : [...new Set(causes.flat())];
}

/**
 * Clock times and durations, which differ between two runs of the same failure.
 * A full date only counts as one where a tool says when it finished. Anywhere
 * else it can be the wrong result itself.
 */
const times =
  /\bFinished at: \d{4}-\d{2}-\d{2}T\S+|\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b|\b\d{1,2}:\d{2} min\b|\b\d+(?:\.\d+)? ?m?s\b|\bduration_ms:? \d+(?:\.\d+)?/g;

/** Finds the directory that the runtime creates for one run. Its name ends in six random characters. */
const workArea = /\/tmp\/(sacty-[A-Za-z0-9]{6})\/(?:source|home)\b/;

/** Any other difference counts, so the output is only compared and never interpreted. */
function sameFailure(a: Check, b: Check): boolean {
  if (a.exit !== b.exit || a.truncated || b.truncated) return false;
  const output = comparable(a.output);
  return output !== '' && output === comparable(b.output);
}

/** Only for the comparison. The records keep the output as it was. */
function comparable(output: string): string {
  // A run has one such directory, so another name in its output still counts.
  const name = workArea.exec(output)?.[1];
  const placed = name === undefined ? output : output.replaceAll(name, 'sacty-');
  return placed.replace(times, '').trim();
}

/** The base only runs the mandatory checks, whose key is their position. */
function checkOnBase({ environment }: Task, key: number, { command }: Check): Check | undefined {
  const before = key < 0 ? undefined : environment?.baseline?.checks.at(key);
  return before !== undefined && same(before.command, command) ? before : undefined;
}

function passedEarlier({ verifications = [] }: Task, run: Verification, key: number): boolean {
  return verifications.some((earlier) => {
    const number = orderNumber(earlier.check_order, key);
    if (number === 0 || number > earlier.count || !sameSetup(earlier, run)) return false;
    return failureDiagnostic(earlier, number) === undefined;
  });
}
