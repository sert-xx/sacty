import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';

import { checkRef, withdrawn } from '../task/feedback.js';

/**
 * The current checks as a worker may see them. A person can stop the use of a
 * failure log. Lists of test files stay with the controller, which reports
 * their changes separately.
 */
export function workerEvidence(task: Task): Check[] {
  const revision = task.verifications?.at(-1)?.revision;
  return (task.checks ?? []).map((check, i) => {
    const { test_selection: selection, ...evidence } = check;
    if (check.exit !== 0 && revision !== undefined && withdrawn(task, checkRef(revision, i + 1))) {
      return { ...evidence, output: '検証ログの参考利用は停止されています。', truncated: true };
    }
    if (selection === undefined) return evidence;
    return { ...evidence, test_selection: { count: selection.count, skipped: selection.skipped ?? 0 } };
  });
}

/**
 * Binds the reports to everything that their observers received. Undefined if
 * they cannot outlive the verification. Only an observer that never sees the
 * checks is independent of the commands, so nothing else may be left out.
 */
export function observationSeal(task: Task, pinned: Pinned): string | undefined {
  const { reports = {} } = task;
  if (pinned.project.overlap_observations !== true || Object.keys(reports).length === 0) return undefined;
  return digest({
    id: task.id,
    base: task.base,
    source_digest: task.source_digest,
    manifest_digest: task.manifest_digest,
    pinned: { ...pinned, project: { ...pinned.project, checks: [] } },
    input: task.input,
    brief: task.brief,
    candidate: task.candidate,
    amendments: task.amendments,
    answers: task.answers,
    guidance: task.guidance,
    reports,
  });
}
