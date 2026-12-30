import type { Task, TestEdit } from '@sacty/contracts/task';
import { failedTestLines, testEditRuns, testEdits } from '@sacty/domain/verification';

import { recordedChecks } from '../history.js';
import type { Dependencies } from '../service.js';
import { currentVersion, ifIntact } from '../versions.js';

/**
 * Finds the removed lines of tests that an earlier failure had printed. For
 * display only. A failure whose original is lost is left out.
 */
export async function findTestEdits(deps: Pick<Dependencies, 'tasks'>, task: Task): Promise<TestEdit[]> {
  const failures: Parameters<typeof testEdits>[0][number][] = [];
  for (const run of testEditRuns(task)) {
    const checks = await ifIntact(() => recordedChecks(deps, task, run));
    const lines = failedTestLines(task, run, checks ?? []);
    if (lines.length === 0) continue;
    const version = await ifIntact(() => deps.tasks.read(task, `version/${run.candidate_id}`, run.digest));
    if (version !== undefined) failures.push({ lines, delta: version.delta });
  }
  if (failures.length === 0) return [];
  const current = await ifIntact(() => currentVersion(deps, task));
  return current === undefined ? [] : testEdits(failures, current.patch);
}
