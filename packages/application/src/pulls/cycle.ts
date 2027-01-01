import { digest } from '@sacty/contracts/digest';
import { maxPullComments } from '@sacty/contracts/job';
import { maxEarlier, type PullRepair } from '@sacty/contracts/policy';
import { isStoreError, type Store } from '@sacty/contracts/store';
import type { PullComment, PullFeed, PullReview, Task } from '@sacty/contracts/task';
import { amendmentRevision } from '@sacty/domain/policy';
import { actions, currentDigest, orchestrated, shorten } from '@sacty/domain/task';

import { clear } from '../decisions/operation.js';
import { confirmRevisable } from '../decisions/publication.js';
import { countUnread } from '../engine/pull-input.js';
import { isApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import { checkSources } from '../outputs.js';
import { confirmPermission } from '../permission.js';
import type { StoredTask } from '../tasks.js';
import { advice, concerns, earlierNote, findEarlier, isSettled, keyOf, withEarlier } from './posts.js';
import type { PullDependencies } from './watch.js';

/** How often one version is reviewed at most, whatever people add to it. */
const maxRounds = 3;

/** Why a person has to go on. Each reason ends with what that person can do. */
const reasons = {
  exhausted: `この版のレビューは上限の ${maxRounds} 回に達しました。その後の投稿の変化は、自動では確認していません`,
  failed: 'レビューの開始後に GitHub の CI の失敗を確認しました。ログは読まないため、原因は判断していません',
  crowded: `未対応の投稿が、一度に確認できる ${maxPullComments} 件を超えました。一部の投稿だけでは自動修正しません`,
  cut: '全文をレビューに渡せていない投稿があるため、自動修正を始めていません',
  vague: '修正する問題と必要な結果を具体的に確認できないため、自動修正を始めていません',
  disabled: '自動修正は無効です',
  spent: '自動修正の上限に達しました',
  recurring:
    '以前に PR のレビューから自動修正した問題が、同じ内容で再び見つかりました。自動修正は繰り返しません',
  numerous: `PR のレビューで採用した問題が、修正後にまとめて確認できる ${maxEarlier} 件を超えました。未確認の問題を残さないよう、自動修正を始めていません`,
  returned: '自動修正の後の確認で、公開済みの版と同じ内容に戻りました。自動修正は繰り返しません',
} as const;

/**
 * Decides what the last look at an open pull request leads to: a review of the
 * published version, the repair that a finished review has proposed, a question to
 * a person, or nothing. Call it right after that look, within the lease of the store.
 *
 * What GitHub shows is only material. No post, check or approving review orders or
 * approves anything here, and nothing is written there. The answer only depends on
 * the stored task, so a restart repeats neither a review nor a repair.
 *
 * Rejects without storing anything if the permission or the pull request does not
 * allow the next step, or with the `conflict` of a person who was faster.
 */
export async function considerPull(
  deps: PullDependencies,
  stored: StoredTask,
  signal: AbortSignal,
): Promise<void> {
  const { pr_feed: feed, pr_review: last } = stored.task;
  if (feed === undefined || !isRevisable(stored.task, feed)) return;
  if (await hasStoppedSource(deps, stored.task, signal)) return;

  const seen = new Set(last?.seen);
  const unanswered = new Set(last && !isSettled(last, feed.head) ? last.comments.map(keyOf) : []);
  const due = feed.comments.filter((post) => {
    const key = keyOf(post);
    return concerns(post, feed.head) && (unanswered.has(key) || !seen.has(key));
  });
  if (last?.head !== feed.head) return begin(deps, stored, feed, due, unanswered, signal);

  const added = due.some((post) => !seen.has(keyOf(post)));
  // Without an addition, only the posts of the last round are left. People can take them back.
  const withdrawn = last.phase === 'fix' && !feed.partial && due.length < last.comments.length;
  if (added || withdrawn) {
    if (last.round >= maxRounds) return handOver(deps, stored, last, 'exhausted', signal);
    // Another round would leave out a post that the proposed repair may be meant for.
    const crowded = unanswered.size > 0 && due.length > maxPullComments;
    if (crowded) return handOver(deps, stored, last, 'crowded', signal);
    return begin(deps, stored, feed, due, unanswered, signal);
  }

  // Without news, no other outcome leads on. An unfinished review could only fail again.
  if (last.phase === 'applied') return handOver(deps, stored, last, 'returned', signal);
  const left = findEarlier(feed, last);
  // Also before a repair, because the request may speak against it.
  if (left.length > 0) return askAbout(deps, stored, last, left, signal);
  if (last.phase === 'fix') return repair(deps, stored, last, feed, signal);
  // Only the state of the checks is known, not their logs, so another round could not explain
  // the failure. A person has to, and what the clear review has settled is not opened again.
  if (last.phase === 'clear' && feed.ci === 'failure') {
    return handOver(deps, stored, { ...last, comments: [] }, 'failed', signal);
  }
}

/**
 * Whether a person could order a revision of the published version now. Once people
 * have marked the pull request as ready or have stopped the version, they go on alone.
 */
function isRevisable(task: Task, { draft, head, status }: PullFeed): boolean {
  if (task.state !== 'published' || status !== 'open' || head !== task.pr_head) return false;
  return draft && actions(task).includes('revise');
}

/**
 * Whether a source of the version may no longer be used. Then nothing follows from the
 * look, not even a question, because its answer would be a revision. That is no failure
 * of the look either. The detail of the task warns about the source on its own.
 */
async function hasStoppedSource(deps: PullDependencies, task: Task, signal: AbortSignal): Promise<boolean> {
  if ((task.input.from ?? []).length === 0 && !task.development) return false;
  try {
    await checkSources(deps, task, signal);
    return false;
  } catch (error) {
    if (isApplicationError(error, 'sharing')) return true;
    throw error;
  }
}

/**
 * Queues a review of the published version. Its evidence and the answers of people
 * stay as they are, and so does the pull request.
 */
async function begin(
  deps: PullDependencies,
  stored: StoredTask,
  feed: PullFeed,
  due: readonly PullComment[],
  unanswered: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<void> {
  const { task } = stored;
  const { pr_review: last } = task;
  await confirmPermission(deps, task, await deps.tasks.pinned(task), signal);
  signal.throwIfAborted();

  const { ci, head } = feed;
  const read = last?.seen ?? [];
  const round = last?.head === head ? last.round + 1 : 1;
  const comments = due.slice(0, maxPullComments);
  // Whatever this round leaves out stays unseen, so that a later one takes it.
  const seen = [...read.filter((key) => !unanswered.has(key)), ...comments.map(keyOf)];
  const next = structuredClone(task);
  next.pr_review = { head, round, phase: 'observing', summary: '', seen, comments, ci };
  next.state = 'queued';
  next.stage = orchestrated(task) ? 'observe' : 'review';
  next.retries = 0;
  clear(next, 'problem');

  const notes = [
    `公開した版のレビューを始めます（この版で ${round} 回目）`,
    `確認する投稿は ${comments.length} 件です`,
  ];
  const left = due.length - comments.length;
  if (left > 0) notes.push(`残りの ${left} 件は、この回に含めていません`);
  const others = feed.comments.filter(
    (post) => post.trusted && !concerns(post, head) && !read.includes(keyOf(post)),
  );
  if (others.length > 0) {
    notes.push(`前の版か変更済みの箇所への投稿と、本文のない投稿の ${others.length} 件は対象外です`);
  }
  await deps.tasks.save(stored, next, { event: { kind: 'pr_review', detail: notes.join('。') } });
}

/** Leaves the rest to a person and says why, once. What the review has found stays with it. */
async function handOver(
  { tasks }: Pick<PullDependencies, 'tasks'>,
  stored: StoredTask,
  review: PullReview,
  reason: keyof typeof reasons,
  signal: AbortSignal,
): Promise<void> {
  const detail = `${reasons[reason]}。${advice}`;
  if (review.phase === 'attention' && review.summary.startsWith(detail)) return;
  signal.throwIfAborted();
  const next = structuredClone(stored.task);
  next.pr_review = { ...review, phase: 'attention', summary: `${detail}${review.summary}` };
  await tasks.save(stored, next, { event: { kind: 'pr_attention', detail } });
}

/**
 * Asks a person about requests that no review of this version may receive. The end of
 * a clear review has already done so for those that were known when it began.
 */
async function askAbout(
  { tasks }: Pick<PullDependencies, 'tasks'>,
  stored: StoredTask,
  review: PullReview,
  requests: readonly PullComment[],
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const next = structuredClone(stored.task);
  next.pr_review = withEarlier(review, requests);
  await tasks.save(stored, next, { event: { kind: 'pr_attention', detail: earlierNote } });
}

/**
 * Starts the repair that the orchestrator has proposed, for the same pull request.
 * It counts as one of the automatic repairs. The author goes on from the whole
 * change so far, and the result has to pass every check and decision again before
 * it replaces the published version.
 */
async function repair(
  deps: PullDependencies,
  stored: StoredTask,
  review: PullReview,
  feed: PullFeed,
  signal: AbortSignal,
): Promise<void> {
  // What could not be read may speak against the repair. A later look can be complete.
  if (feed.partial || feed.ci === 'unknown') return;
  const { task } = stored;
  const { judgment, repair: order = '' } = review;
  const corrections = judgment?.verdict === 'change' ? (judgment.corrections ?? []) : [];
  if (!orchestrated(task) || corrections.length === 0 || order === '') {
    return handOver(deps, stored, review, 'vague', signal);
  }
  if (countUnread(review) > 0) return handOver(deps, stored, review, 'cut', signal);
  if (task.reworks >= task.max_reworks) {
    return handOver(deps, stored, review, task.max_reworks === 0 ? 'disabled' : 'spent', signal);
  }
  // The same problem is the same one, whoever has reported it this time.
  const problems = new Map(
    corrections.map(({ basis, source, example, expected }) => {
      const problem = { basis, source, example, expected };
      return [`pull-repair/${digest(problem)}` as const, problem];
    }),
  );
  if (await hasObject(deps.store, task.id, [...problems.keys()])) {
    return handOver(deps, stored, review, 'recurring', signal);
  }
  // Every later decision has to answer all of them, and it can only take so many.
  const { pr_repairs: earlier = [] } = task;
  const adopted = earlier.reduce((sum, before) => sum + before.corrections.length, problems.size);
  if (adopted > maxEarlier) return handOver(deps, stored, review, 'numerous', signal);

  const settings = await confirmPermission(deps, task, await deps.tasks.pinned(task), signal);
  await confirmRevisable({ ...deps, settings: async () => settings }, task, signal);
  signal.throwIfAborted();

  // Nobody has asked for it. So unlike the revision of a person, it leaves no request
  // and no answer, renews no provider, and keeps the list of the versions tried so far.
  const next = structuredClone(task);
  next.pr_review = { ...review, phase: 'applied' };
  next.pr_previous = task.pr_head;
  clear(next, 'pr_head', 'pr_status', 'problem');
  clear(next, 'work_order', 'parts', 'amend_request', 'direct_amendment', 'revision_paths');
  next.repair = order;
  // The order ends with the next version and the review with the one after it. This stays.
  const record: PullRepair = {
    decisions: (task.decisions ?? []).length,
    digest: currentDigest(task),
    conditions_revision: amendmentRevision(task.amendments),
    corrections: [...problems.values()],
  };
  next.pr_repairs = [...earlier, record];
  next.reworks += 1;
  next.retries = 0;
  next.state = 'queued';
  next.stage = 'implement';
  const count = `自動修正 ${next.reworks}/${next.max_reworks}`;
  const detail = `${count}。PR のレビューで採用した修正を、同じ PR に向けて始めます。${shorten(order, 240)}`;
  const objects = [...problems].map(([name, problem]) => evidence(name, problem));
  await deps.tasks.save(stored, next, { event: { kind: 'rework', detail }, objects });
}

/** Whether the task already has an object with one of the names. */
async function hasObject(store: Pick<Store, 'object'>, id: string, names: readonly string[]): Promise<boolean> {
  for (const name of names) {
    try {
      await store.object(id, name);
      return true;
    } catch (error) {
      if (isStoreError(error, 'not_found')) continue;
      // The name alone tells what was repaired, so the content does not matter.
      if (isStoreError(error, 'damaged')) return true;
      throw error;
    }
  }
  return false;
}
