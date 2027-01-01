import type { State } from '@sacty/contracts/task';

import { ApplicationError } from './errors.js';
import { loadArtifact } from './outputs.js';
import { readDetail } from './records/detail.js';
import { compareExamples } from './records/examples.js';
import { addFeedback } from './records/feedback.js';
import { openJournal } from './records/journal.js';
import { listOlder, listRows } from './records/rows.js';
import { changeSharing } from './records/sharing.js';
import { confirmedVersion, confirmHandover } from './release.js';
import type { Dependencies, Records } from './service.js';
import { currentVersion } from './versions.js';

/**
 * A person can take the change in these states, once its evidence has been
 * confirmed. An open publication does not change the approved version.
 */
const deliverable: ReadonlySet<State> = new Set(['ready', 'approved', 'publishing', 'published']);

/**
 * Shows tasks, their records and their results. Only `annotate` and `sharing`
 * store something, and neither of them changes a recorded result.
 */
export function createRecords(
  deps: Pick<Dependencies, 'tasks' | 'store' | 'settings' | 'contexts' | 'now'>,
): Records {
  const { tasks } = deps;

  async function readPatch(
    id: string,
    deliver: boolean,
    displayed: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const { task } = await tasks.get(id);
    if (task.candidate === undefined) throw new ApplicationError('not_ready');
    if (displayed !== undefined && displayed !== task.candidate.digest) throw new ApplicationError('conflict');
    if (!deliver) return (await currentVersion(deps, task)).patch;
    if (!deliverable.has(task.state)) throw new ApplicationError('not_ready');
    const settings = await confirmHandover(deps, task, signal);
    return (await confirmedVersion({ tasks, settings: async () => settings }, task, signal)).patch;
  }

  return {
    get: async (id) => (await tasks.get(id)).task,
    list: (limit) => tasks.list(limit),
    rows: listRows(deps),
    olderRows: listOlder(deps),
    detail: (id, signal) => readDetail(deps, id, signal),
    comparisons: (task) => compareExamples(deps, task),
    patch: (id, deliver, signal) => readPatch(id, deliver, undefined, signal),
    patchAt: (id, deliver, digest, signal) => readPatch(id, deliver, digest, signal),
    recall: (id, lookup, signal) => openJournal(deps, id, lookup, signal),
    annotate: (id, feedback, by, signal) => addFeedback(deps, id, feedback, by, signal),
    artifact: (project, ref, signal) => loadArtifact(deps, project, ref, signal),
    sharing: (ref, revision, mode, by, signal) => changeSharing(deps, ref, revision, mode, by, signal),
  };
}
