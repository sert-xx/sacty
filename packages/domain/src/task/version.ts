import { digest } from '@sacty/contracts/digest';
import type { Task } from '@sacty/contracts/task';

import { validCheck } from '../job.js';
import { amendmentRevision, amendmentTarget, applyAmendments } from '../policy.js';

/** Whether an orchestrator decides. Otherwise the opinions of the reviewers do. */
export function orchestrated({ agent_names }: Task): boolean {
  return (agent_names.decide ?? '') !== '';
}

/** The agreed criteria before any amendment. */
export function originalCriteria({ brief, input }: Task): string[] {
  return brief?.criteria ?? input.criteria ?? [];
}

/** The current criteria. Throws if the amendments do not lead to them. */
export function criteria(task: Task): string[] {
  return applyAmendments(task.amendments, originalCriteria(task));
}

/** The criteria that a record was based on. Undefined if no amendment has this revision. */
export function criteriaAt(task: Task, revision: number): string[] | undefined {
  const changes = (task.amendments ?? []).filter((change) => change.revision <= revision);
  if (amendmentRevision(changes) !== revision) return undefined;
  return applyAmendments(changes, originalCriteria(task));
}

/** The content of the current version. Without a change, it is the base. */
export function currentDigest({ candidate, base }: Task): string {
  return candidate?.digest ?? base;
}

/** Identifies the current version together with its criteria. Attempts and reports refer to it. */
export function target(task: Task): string {
  return amendmentTarget(task.amendments, currentDigest(task));
}

/** Whether every check passed on exactly the current version. */
export function verified(task: Task): boolean {
  const { candidate, checked, checks = [] } = task;
  if (candidate === undefined || checked !== candidate.digest || checks.length === 0) return false;
  if (!checks.every((check) => check.exit === 0 && validCheck(check))) return false;
  return !orchestrated(task) || task.check_seal === digest(checks);
}
