import { verified } from '../task/version.js';
import type { AuditRecord, Delivery } from '@sacty/contracts/audit';
import { digest } from '@sacty/contracts/digest';
import type { Task } from '@sacty/contracts/task';

export function completed(task: Task): boolean {
  return (
    task.state === 'delivered' ||
    (task.state === 'approved' && (!task.github || task.repair_pull?.writable === false) && !task.problem) ||
    (task.state === 'published' &&
      (task.pr_status === 'merged' || (task.pr_first !== true && task.pr_status !== 'closed')))
  );
}

export function reviewable(task: Task): boolean {
  if (task.member || task.audit_of) return false;
  return !!task.foreign_merge || completed(task) || (task.state === 'canceled' && !!task.bundle?.approval);
}

/** Do not take notification, posting receipts, page sharing, or bookkeeping for a new delivery. */
export function edition(task: Task): string {
  const review = task.external_review?.rounds.at(-1);
  return digest({
    base: task.base,
    change: task.candidate?.digest,
    conditions: task.amendments?.at(-1)?.revision,
    head: task.foreign_merge ?? task.repair_pull?.applied ?? task.pr_head,
    outputs: task.outputs?.map(({ ref, digest }) => ({ ref, digest })),
    review: review?.snapshot,
    bundle: task.bundle?.observed,
    operation: task.operation && {
      binding: task.operation.choice.binding,
      after: task.operation.after,
      result: task.operation.result,
    },
  });
}

export function currentDelivery(task: Task, delivery: Delivery): boolean {
  return (
    task.delivery?.revision === delivery.revision && reviewable(task) && delivery.version === edition(task)
  );
}

/** A previous observation of an open pull cannot account for comments added before merge. */
export function completeMergeFeed(task: Task): boolean {
  const feed = task.pr_feed;
  if (!feed || feed.partial) return false;
  if (task.foreign_merge) return feed.foreign_merge === true && feed.head === task.foreign_merge;
  return feed.status === 'merged' && feed.head === task.pr_head;
}

export function deliveryOf(task: Task, revision: number, previous?: number): Delivery {
  const round = task.external_review?.rounds.at(-1);
  return {
    revision,
    previous,
    decisions: task.decisions?.length ?? 0,
    version: edition(task),
    digest: task.candidate?.digest ?? task.outputs?.at(-1)?.digest ?? round?.snapshot,
    head: task.foreign_merge ?? task.repair_pull?.applied ?? task.pr_head ?? round?.head,
  };
}

/** Pin links now so a later revision cannot change which original records a pending audit checks. */
export function anchor(task: Task): AuditRecord['anchor'] {
  if (task.bundle || task.operation) return;
  const { candidate, pr_feed: feed } = task;
  return {
    outputs: task.outputs?.length ?? 0,
    round: task.external_review?.rounds.length,
    patch: candidate && {
      id: candidate.id,
      digest: candidate.digest,
      checks: digest(task.checks ?? []),
      passed: verified(task),
      basis: task.release_basis,
      head: task.pr_head,
      foreign: task.foreign_merge,
      repairs: task.pr_repairs?.length ?? 0,
      publication: task.published_url
        ? {
            merged: task.pr_status === 'merged',
            incomplete: !completeMergeFeed(task),
            mergedHead: feed?.status === 'merged' ? feed.head : undefined,
          }
        : undefined,
    },
  };
}
export function auditKey(id: string, revision: number): string {
  return id + '@' + revision;
}
