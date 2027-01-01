import { digest } from '@sacty/contracts/digest';
import { isStoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Match, Pinned, PinnedProject, Recollection, Task } from '@sacty/contracts/task';
import { readable } from '@sacty/domain/project';
import { withdrawn } from '@sacty/domain/task';

import { ApplicationError, isApplicationError } from './errors.js';
import { evidence } from './evidence.js';
import { original } from './history.js';
import { checkSources, recordedTrial } from './outputs.js';
import type { Dependencies } from './service.js';
import { ifIntact } from './versions.js';

type WatchDependencies = Pick<Dependencies, 'tasks' | 'store' | 'settings'>;

/**
 * Publishes a failure to later tasks of the project by its fingerprint alone.
 * Undefined if this task has already done so. Rejects with `sharing` if the
 * record may not be used elsewhere.
 */
export async function watchObject(
  deps: WatchDependencies,
  task: Task,
  entry: Recollection,
  signal?: AbortSignal,
): Promise<StoredObject | undefined> {
  const { project } = await deps.tasks.pinned(task);
  const { diagnostic = '' } = entry;
  if (inspected(project) || diagnostic === '') throw new ApplicationError('sharing');
  await checkReusable(deps, task, entry, signal);
  const name = watchName(task.input.project, project, diagnostic);
  try {
    await deps.store.object(task.id, name);
    return undefined;
  } catch (error) {
    if (!isStoreError(error, 'not_found')) throw error;
    return evidence(name, diagnostic);
  }
}

/**
 * Finds a failure of another task that a person watches and that has the same
 * fingerprint. The link is for the owner of `task`. Never pass the text, the
 * number or the assessment of the other record to a worker.
 */
export async function watchedFailure(
  deps: WatchDependencies,
  task: Task,
  { project }: Pinned,
  diagnostic: string,
  signal?: AbortSignal,
): Promise<Match | undefined> {
  if (diagnostic === '' || inspected(project)) return undefined;
  const owners = await deps.store.objectOwners(watchName(task.input.project, project, diagnostic));
  const others = owners.filter((id) => id !== task.id);
  if (others.length === 0 || !(await permitted(() => checkSources(deps, task, signal)))) return undefined;

  for (const id of others) {
    signal?.throwIfAborted();
    const source = await ifIntact(async () => {
      const { task: other } = await deps.tasks.get(id);
      return { other, pinned: await deps.tasks.pinned(other) };
    });
    if (source === undefined) continue;
    const { other, pinned } = source;
    if (other.input.project !== task.input.project || !readable(pinned.project, project)) continue;
    for (const ref of watchedRefs(other)) {
      const entry = await ifIntact(() => original(deps, other, ref, signal));
      if (entry === undefined || entry.diagnostic !== diagnostic) continue;
      if (await permitted(() => checkReusable(deps, other, entry, signal))) return { task: id, ref };
    }
  }
  return undefined;
}

/** The records that a person still watches, the last assessment first. */
function watchedRefs({ feedback = [] }: Task): string[] {
  const latest = new Map(feedback.map((note) => [note.ref, note]));
  return feedback
    .filter((note) => note.mode === 'watch' && latest.get(note.ref) === note)
    .map(({ ref }) => ref)
    .reverse();
}

/** Rejects with `sharing` if a person has stopped the record, its trial or a source of the task. */
async function checkReusable(
  deps: WatchDependencies,
  task: Task,
  entry: Recollection,
  signal: AbortSignal | undefined,
): Promise<void> {
  const trial = await recordedTrial(deps, task, entry, signal);
  if (trial?.withdrawn === true || withdrawn(task, entry.ref)) throw new ApplicationError('sharing');
  await checkSources(deps, task, signal);
}

/** A failed connection is not a missing permission. */
async function permitted(check: () => Promise<unknown>): Promise<boolean> {
  try {
    await check();
    return true;
  } catch (error) {
    if (isApplicationError(error, 'sharing') || isApplicationError(error, 'snapshot')) return false;
    throw error;
  }
}

/** The log of an inspection stays with its own task. */
function inspected({ inspections = [] }: PinnedProject): boolean {
  return inspections.length > 0;
}

/** Another repository behind the same project name gives another key. */
function watchName(
  name: string,
  { source = 'local', path, github, branch }: PinnedProject,
  diagnostic: string,
): `watch/${string}` {
  return `watch/${digest({ project: name, source, path, github, branch, diagnostic })}`;
}
