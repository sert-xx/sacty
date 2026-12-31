/** What the review of a published version asks next, and what its workers learn from GitHub. */
import {
  type Instructions,
  maxPullCommentLength,
  maxPullComments,
  type PullReviewInput,
} from '@sacty/contracts/job';
import type { Lens } from '@sacty/contracts/policy';
import type { Attempt, PullComment, PullReview, Task } from '@sacty/contracts/task';
import { missingReports, observerLenses } from '@sacty/domain/policy';
import { currentDigest, orchestrated, shorten, target, verified } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { versionInput } from './decision-input.js';

const kinds: Readonly<Record<PullComment['kind'], string>> = {
  comment: 'コメント',
  review: 'レビュー',
  line: '行へのコメント',
};

/** The perspectives that have not reported on the published version yet, in the order to ask them. */
export function missingLenses(task: Task, { opinions = {}, reports }: PullReview): Lens[] {
  if (orchestrated(task)) return missingReports(reports, target(task));
  const digest = currentDigest(task);
  return observerLenses().filter((lens) => opinions[lens]?.digest !== digest);
}

/**
 * The one attempt that comes next: a perspective, or the ruling without any.
 * Rejects with `snapshot` unless the review is about the published commit, its
 * version is still verified, and the stage is the one that this attempt needs.
 */
export function nextRole(task: Task, review: PullReview): Pick<Attempt, 'lens'> {
  const [lens] = missingLenses(task, review);
  const observing = orchestrated(task) ? 'observe' : 'review';
  const [stage, phase] = lens === undefined ? ['decide', 'deciding'] : [observing, 'observing'];
  const current = review.head === task.pr_head && verified(task);
  if (!current || task.stage !== stage || review.phase !== phase) throw new ApplicationError('snapshot');
  return lens === undefined ? {} : { lens };
}

/** The last guard before a model. Text of anyone else is never read, whatever the review holds. */
export function trustedComments({ comments }: PullReview): PullComment[] {
  return comments.filter(({ trusted }) => trusted);
}

/** Every post comes with its origin, so that a worker can tell it from the request. */
export function pullInput(review: PullReview): PullReviewInput {
  const { ci, head } = review;
  const comments = trustedComments(review).slice(0, maxPullComments);
  return { head, ci, comments: comments.map((post) => shorten(quote(post), maxPullCommentLength)) };
}

/** The number of posts that the workers did not receive in full, so that nobody takes them for settled. */
export function countUnread(review: PullReview): number {
  const { comments: sent } = pullInput(review);
  const posts = trustedComments(review);
  return posts.filter((post, i) => post.truncated === true || sent[i] !== quote(post)).length;
}

/** What a ruling after the publication answers. Its acceptance has to use the same. */
export function pullDecisionInput(task: Task, review: PullReview): Instructions {
  return { ...versionInput(task), reports: review.reports, pull_review: pullInput(review) };
}

function quote({ author, body, kind, line, outdated, path, request_changes, truncated }: PullComment): string {
  const heading = [kinds[kind], author];
  if (path !== undefined) heading.push(line === undefined ? path : `${path}:${line}`);
  if (request_changes === true) heading.push('変更の要求');
  if (outdated === true) heading.push('その後に変わった箇所');
  if (truncated === true) heading.push('本文は途中まで');
  return `${heading.join(' · ')}\n${body}`.trim();
}
