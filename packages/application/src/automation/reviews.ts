import type { Followed, Rule, GitHubSubscription } from '@sacty/contracts/automation';
import type { Task } from '@sacty/contracts/task';
import { digest } from '@sacty/contracts/digest';
import { currentPacket } from '../reviews/target.js';
import { reviewIntake } from '../reviews/intake.js';
import { reviewPacket } from '../reviews/round.js';
import { reviewPosting } from '../reviews/post.js';
import type { Dependencies } from '../service.js';
import { controller } from './requests.js';
import { assertActive, log } from './registry.js';

/** The trigger may disappear when a reviewer replies. Keep following the accepted PR independently. */
export async function followPR(
  deps: Dependencies,
  rule: Rule,
  sub: GitHubSubscription,
  item: Followed,
  task: Task,
  now: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const review = task.external_review;
  const round = review?.rounds.at(-1);
  if (
    !round ||
    !review ||
    !item.own ||
    task.origin?.rule !== rule.id ||
    task.state === 'canceled' ||
    !review.auto
  )
    return false;
  if (task.state !== 'delivered') return true;
  if (item.checked_round !== review.rounds.length) {
    item.checked_round = review.rounds.length;
    delete item.check_after;
    delete item.quiet;
  }
  if (item.check_after && item.check_after > now && !item.requested) return true;
  const defer = () => {
    item.quiet = Math.min(4, (item.quiet ?? 0) + 1);
    item.check_after = now + Math.min(30 * 60000, 2 ** item.quiet * 120000);
  };
  const by = controller(rule);
  const posting = reviewPosting(deps);
  const record = (detail: string, status: 'checked' | 'posted' | 'reconciled') =>
    log(rule, { at: now, status, key: item.key, detail, task: item.task });
  const status = round.publication?.status;
  if (status === 'pending') {
    defer();
    const checked = await posting.reconcileReview(task.id, task.revision, by, signal);
    record(
      checked.external_review?.rounds.at(-1)?.publication?.status === 'posted'
        ? '投稿済みのレビューを確認しました'
        : '自動再送せず、人の確認を待ちます',
      'reconciled',
    );
    return true;
  }
  const unresolved = round.findings.filter((f) => !f.omitted && ['open', 'waiting'].includes(f.state));
  const selected = unresolved.filter((f) => !f.posted && f.state === 'open').map((f) => f.id);
  const clean =
    !round.findings.some((f) => f.posted || f.state === 'unsupported' || f.state === 'waiting' || f.omitted) &&
    !round.omissions.length;
  const send =
    sub.post && !status && !round.stale && (selected.length > 0 || (clean && review.rounds.length === 1));
  if (!item.requested && !send && !round.stale && !unresolved.length) return false;
  const before = await reviewPacket(deps.tasks, task);
  const after = await currentPacket(deps, task, signal);
  await assertActive(deps, rule);
  if (!after.open) {
    delete item.requested;
    record('PR が閉じられました', 'checked');
    return false;
  }
  // A CI-only change is not a reason to buy another review after a completed publication.
  const moved =
    round.stale ||
    round.head !== after.head ||
    round.base !== after.base ||
    round.branch !== after.branch ||
    round.ref !== after.ref ||
    round.fork !== after.fork ||
    digest(before.comments) !== digest(after.comments) ||
    before.body !== after.body ||
    before.title !== after.title;
  if (moved || (send && digest(after) !== round.snapshot)) {
    const refreshed = await reviewIntake(deps).refreshReview(task.id, task.revision, by, signal);
    delete item.requested;
    if (refreshed.revision !== task.revision) record('作者の更新・返信をまとめて再レビューします', 'checked');
    return true;
  }
  delete item.requested;
  if (send) {
    const posted = await posting.postReview(task.id, { revision: task.revision, selected }, by, signal);
    const state = posted.external_review?.rounds.at(-1)?.publication?.status;
    if (state === 'posted') record('選別済みの指摘を COMMENT として投稿しました', 'posted');
    else record('投稿中に更新されました。次の確認で照合します', 'checked');
    return true;
  }
  if (unresolved.length) defer();
  return unresolved.length > 0;
}
