import { digest } from '@sacty/contracts/digest';
import type { Pinned, Task, Version } from '@sacty/contracts/task';
import { coversPlan, currentProject, runningSettings, sourceWithdrawal } from '@sacty/domain/project';
import { checked, latest, orchestrated } from '@sacty/domain/task';
import { describesChecks } from '@sacty/domain/verification/runs';

import { confirmRuns } from './content.js';
import { ApplicationError, callPort } from './errors.js';
import { recordedChecks } from './history.js';
import { checkSources, requireInspections } from './outputs.js';
import { WithdrawnError } from './permission.js';
import type { Settings } from './ports.js';
import type { Dependencies } from './service.js';
import { currentVersion } from './versions.js';

type ReleaseDependencies = Pick<Dependencies, 'tasks' | 'settings'>;

/**
 * Reads the current change for an acceptance, a delivery or a publication. The
 * task is only a summary, so its checks, measurements and decision have to
 * match their originals. Rejects with `not_ready` if one of them or required
 * work is still open,
 * with `sharing` if a person has stopped the version or a source of it, and
 * with `snapshot` if an original is missing or altered.
 *
 * The caller decides in which states this is allowed.
 */
export async function confirmedVersion(
  deps: ReleaseDependencies,
  task: Task,
  signal?: AbortSignal,
): Promise<Version> {
  if (task.unmet !== undefined || !checked(task)) throw new ApplicationError('not_ready');
  const output = latest(task);
  if (output?.kind === 'trial' && output.withdrawn === true) throw new ApplicationError('sharing');

  // The paths of the original select the checks that the version needs.
  const version = await currentVersion(deps, task);
  const pinned = runningSettings(task, await deps.tasks.pinned(task));
  if (!coversPlan(task, pinned)) throw new ApplicationError('not_ready');
  await confirmSources(deps, task, pinned, signal);
  await confirmChecks(deps, task);
  await confirmMeasurements(deps, task, pinned);
  const decision = task.decisions?.at(-1);
  if (orchestrated(task) && decision !== undefined) {
    // Its inputs already bind all earlier decisions and the answers of people.
    await deps.tasks.confirm(task, `decision/${decision.id}`, digest(decision));
  }
  signal?.throwIfAborted();
  return version;
}

/**
 * Call it before a change is handed over as a patch or looked up on GitHub, and
 * use the returned settings for that. It rejects with a `WithdrawnError` once the operator no
 * longer permits what the change was read from. Nothing runs, so another
 * environment or agent does not take back what is already verified.
 */
export async function confirmHandover(
  { tasks, settings }: ReleaseDependencies,
  task: Task,
  signal?: AbortSignal,
): Promise<Settings> {
  const pinned = await tasks.pinned(task);
  const current = await callPort(() => settings(signal), signal);
  const reason = sourceWithdrawal(task, pinned, current);
  if (reason !== undefined) throw new WithdrawnError(reason);
  return current;
}

/**
 * Confirms that a change may still rely on its sources, and that the current
 * project and the fixed one can verify it with the inspections that it answers.
 * Call it before the work is approved as well as before its release.
 */
export async function confirmSources(
  { tasks, settings }: ReleaseDependencies,
  task: Task,
  pinned: Pinned,
  signal: AbortSignal | undefined,
): Promise<void> {
  const { from = [] } = task.input;
  if (from.length === 0) return;
  const current = await callPort(() => settings(signal), signal);
  const sources = await checkSources({ tasks, settings: async () => current }, task, signal);
  const project = currentProject(task, pinned, current);
  if (project === undefined) throw new ApplicationError('sharing');
  requireInspections(sources, project);
  requireInspections(sources, pinned.project);
}

async function confirmChecks(deps: ReleaseDependencies, task: Task): Promise<void> {
  const run = task.verifications?.at(-1);
  if (run === undefined || !describesChecks(run, task)) throw new ApplicationError('snapshot');
  await recordedChecks(deps, task, run);
}

/** Reviewers judge without a comparison, so a version of theirs has no measurement to confirm. */
async function confirmMeasurements(deps: ReleaseDependencies, task: Task, pinned: Pinned): Promise<void> {
  const { behavior: runs = [], measuring } = task;
  if (runs.length > 0 || measuring !== undefined) await confirmRuns(deps, task, pinned);
}
