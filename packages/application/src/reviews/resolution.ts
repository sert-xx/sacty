import type { Task } from '@sacty/contracts/task';
import type { Tasks } from '../tasks.js';

/** Replayed after a crash by reconciling the repair; it never schedules a second repair. */
export async function settleRepair(tasks: Tasks, review: Task, id?: string): Promise<Task | undefined> {
  const round = review.external_review?.rounds.at(-1);
  const repair = id ?? round?.repair_id;
  if (!repair || !round || !round.summary || review.state !== 'delivered') return undefined;
  const stored = await tasks.get(repair);
  const next = structuredClone(stored.task),
    link = next.repair_pull;
  if (!link?.applied || !link.writable || link.review !== review.id || link.resolution === 'fixed')
    return stored.task;
  const fixed =
    (round.head === link.applied || round.head === link.seen_at_head) &&
    !round.stale &&
    link.selected.every((ref) => round.findings.some((f) => f.id === ref && f.state === 'fixed'));
  link.resolution = fixed ? 'fixed' : 'waiting';
  if (fixed) next.state = 'delivered';
  if (stored.task.repair_pull?.resolution === link.resolution) return stored.task;
  const event = {
    kind: fixed ? 'repair_resolved' : 'repair_check',
    detail: fixed
      ? '選んだ指摘の解消を追記した版で確認しました'
      : '追記は確認済みです。解消していない指摘、未確認の箇所または作者の変更を確認してください',
  };
  return (await tasks.save(stored, next, { event })).task;
}
