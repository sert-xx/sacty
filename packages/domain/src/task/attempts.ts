import type { Task } from '@sacty/contracts/task';

import { assignments, validateBrief, validLens } from '../policy.js';
import { orchestrated, target } from './version.js';

/** The one-based assignments whose work has not been accepted. */
export function pendingParts({ parts = [] }: Task): number[] {
  return parts.flatMap(({ id }, i) => (id === undefined ? [i + 1] : []));
}

/** Whether the parts match the approved division of the work. */
export function validParts(task: Task): boolean {
  const { stage, parts = [], work_order: order, brief } = task;
  if (stage !== 'implement' || !orchestrated(task) || parts.length === 0) return false;
  if (order !== undefined) return parts.length === assignments(order).length;
  if (task.candidate !== undefined || task.merge !== undefined || brief?.parallel !== true) return false;
  try {
    validateBrief(brief, task.input.criteria);
  } catch {
    return false;
  }
  return parts.length === brief.approach.length;
}

/** Whether the active attempt works on a part that is still pending. */
export function validAssignment(task: Task): boolean {
  const part = task.active?.part;
  return part !== undefined && validParts(task) && pendingParts(task).includes(part);
}

/** Whether the author can still hand the work back, because nothing has been made or planned. */
export function canEscalate(task: Task): boolean {
  return (
    task.stage === 'implement' &&
    orchestrated(task) &&
    task.work_order === undefined &&
    task.merge === undefined &&
    task.auto_planned !== true &&
    (task.schedules ?? []).length === 0 &&
    (task.repair ?? '') === '' &&
    task.candidate === undefined
  );
}

/**
 * Whether the active attempt observes the version that a peer still verifies.
 * The stage of the task stays at verify, and this never authorizes a decision.
 */
export function earlyObserver(task: Task): boolean {
  const { active, candidate, workspace, peers = [] } = task;
  if (task.stage !== 'verify' || candidate === undefined || workspace === undefined) return false;
  if (active?.verify_id === undefined || active.spec.stage !== 'observe') return false;
  if (active.digest !== target(task) || !validLens(active.lens)) return false;
  return peers.some(
    ({ spec, digest, confirmed }) =>
      confirmed &&
      spec.stage === 'verify' &&
      spec.id === active.verify_id &&
      spec.runtime === active.spec.runtime &&
      digest === active.digest,
  );
}
