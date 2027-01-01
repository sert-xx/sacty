import type { PullFeed, PullReview, Standing, StandingCode, Task } from '@sacty/contracts/task';
import { actions, isRefused, mergedMeanwhile, overtaken, publishesItself, stopped } from '@sacty/domain/task';
import { developmentKind, stoppedProposal } from '@sacty/domain/task/development';

import { reconcileAfter } from '../decisions/publication.js';
import { concerns, findEarlier, keyOf } from '../pulls/posts.js';

const attention = (code: StandingCode): Standing => ({ group: 'attention', code });
const active = (code: StandingCode): Standing => ({ group: 'active', code });
const result = (code: StandingCode): Standing => ({ group: 'result', code });
const closed = (code: StandingCode): Standing => ({ group: 'closed', code });

/**
 * What a task waits for, for the list and for the detail. It reads nothing but the task,
 * and it decides nothing: `actions` tells what a person can do, and `considerPull` what
 * follows from a look at GitHub. Whatever it cannot tell is left to a person and never
 * looks like a success.
 *
 * In the state `publishing`, the answer also depends on the time.
 */
export function standingOf(task: Task, now: number): Standing {
  if (task.page_pending !== undefined) return attention('page_unconfirmed');
  if (task.bundle && task.state === 'proposal') return attention('proposal');
  if (task.state === 'coordinating') return task.bundle?.issue ? attention('direction') : active('working');
  switch (task.state) {
    case 'queued':
    case 'running':
    case 'cleaning':
    case 'stopping':
      return active(progressOf(task));
    case 'paused':
    case 'blocked':
      return attention(stopOf(task));
    case 'proposal':
      if (task.unmet !== undefined) return attention('unmet');
      if (actions(task).includes('approve')) return attention('proposal');
      return attention(developmentKind(task) ? 'work_conditions' : 'proposal_only');
    case 'ready':
    case 'approved':
      return whenVerified(task);
    case 'publishing':
      return isPublishing(task, now) ? active(publicationOf(task)) : attention('publish_unconfirmed');
    case 'published':
      return whenPublished(task);
    case 'delivered':
      return result('delivered');
    case 'canceled':
      return closed('canceled');
    default:
      return attention('unknown');
  }
}

function progressOf(task: Task): StandingCode {
  const { pr_first: first, pr_head: head, pr_previous: previous } = task;
  if (first !== true) return 'working';
  // Every revision removes the published commit first, so only a review goes on with it.
  if (head !== undefined) return 'pull_reviewing';
  // A person can go on with the revision after the merge, but not in the same pull request.
  if (mergedMeanwhile(task)) return 'previous_merged';
  return previous === undefined ? 'working' : 'revising';
}

/** A known merge stays the news until the publication has compared the revision with it. */
function publicationOf(task: Task): StandingCode {
  return mergedMeanwhile(task) ? 'previous_merged' : 'publishing';
}

function stopOf(task: Task): StandingCode {
  const possible = actions(task);
  if (possible.includes('cleanup')) return 'cleanup';
  if (mergedMeanwhile(task)) return 'previous_merged';
  if (task.unmet !== undefined) return 'unmet';
  if (task.state === 'paused') return 'paused';
  if (isRefused(task)) return 'permission';
  if (possible.includes('answer') || task.problem?.code === 'planning_question') return 'question';
  if (possible.includes('recheck')) return 'needs_check';
  return possible.includes('retry') ? 'failed' : 'direction';
}

function whenVerified(task: Task): Standing {
  const { pr_first: first, problem, state, unmet } = task;
  if (overtaken(task)) return attention('previous_merged');
  if (unmet !== undefined) return attention('unmet');
  if (stopped(task)) return attention('held');
  if (publishesItself(task)) return active(publicationOf(task));
  if (first === true || (state === 'approved' && problem !== undefined)) return attention('publish_failed');
  return state === 'ready' ? attention('change_ready') : result('approved');
}

/** Without a stored outcome, the publication may still be running. After this time, it has been interrupted. */
function isPublishing({ action_at: started = 0, problem }: Task, now: number): boolean {
  return problem === undefined && now - started < reconcileAfter;
}

function whenPublished(task: Task): Standing {
  const { pr_feed: feed, pr_first: first, pr_head: head, pr_status: status = 'open' } = task;
  if (first !== true) return result('published');
  if (status === 'merged') return result('merged');
  if (status === 'changed') return attention('pull_changed');
  // People have ended it themselves. If they open it again, a later look notes that.
  if (status === 'closed') return closed('pull_closed');
  // GitHub still permits the merge, so this comes before everything that could suggest one.
  if (stopped(task)) return attention('held');
  if (status !== 'open' || task.pr_watch_failed === true) return attention('pull_unconfirmed');
  // The reading can still be the one of the version before.
  if (feed === undefined || feed.head !== head) return active('pull_created');
  // A person has looked since, and the pull request is open again.
  if (feed.status !== 'open') return attention('pull_unconfirmed');
  return whenOpen(task, feed);
}

const afterReview: Readonly<Record<PullFeed['ci'], StandingCode>> = {
  failure: 'ci_failed',
  pending: 'ci_pending',
  unknown: 'ci_unknown',
  none: 'ci_none',
  success: 'pull_ready',
};

/** The order puts what speaks against a merge first, so that `pull_ready` leaves nothing out. */
function whenOpen(task: Task, feed: PullFeed): Standing {
  const { pr_review: last } = task;
  const review = last?.head === feed.head ? last : undefined;
  const phase = review?.phase;
  if (phase === 'fix') return repairsItself(task, feed) ? active('pull_fix') : attention('pull_fix');
  // The look that stores the reading also begins the first review of a version, whatever
  // the checks show. If that fails, the task is marked, and `whenPublished` tells a person.
  if (review === undefined && goesOnAlone(task, feed)) return active('pull_created');
  if (feed.ci === 'failure') return attention('ci_failed');
  // A repair that has brought back the published version is left to a person as well.
  if (phase === 'attention' || phase === 'applied') return attention('pull_attention');
  if (phase !== undefined && phase !== 'clear') return attention('review_incomplete');
  if (!feed.draft) return attention('pull_undrafted');
  if (review === undefined) return attention('pull_unreviewed');
  if (hasOpenPosts(feed, review)) return attention('pull_attention');
  if (feed.partial) return attention('posts_unconfirmed');
  if (task.member && feed.ci === 'success') return attention('pull_attention');
  return attention(afterReview[feed.ci] ?? 'ci_unknown');
}

/**
 * Whether people have written something that a clear review does not cover: a post that
 * it has not received, or a request for changes that is not about exactly this version.
 * `considerPull` usually takes both further at once. With a stopped source it does not,
 * and then they would stay behind the clear review.
 */
function hasOpenPosts(feed: PullFeed, review: PullReview): boolean {
  const seen = new Set(review.seen);
  const missed = feed.comments.some((post) => concerns(post, feed.head) && !seen.has(keyOf(post)));
  return missed || findEarlier(feed, review).length > 0;
}

/** Whether the next look starts the proposed repair, as far as the task alone can tell. */
function repairsItself(task: Task, feed: PullFeed): boolean {
  if (feed.partial || feed.ci === 'unknown') return false;
  return task.reworks < task.max_reworks && goesOnAlone(task, feed);
}

/**
 * Whether a look at the open pull request may lead on without a person. A stopped source
 * would keep it from that, and the task does not tell, so with any source it is not certain.
 */
function goesOnAlone(task: Task, { draft }: PullFeed): boolean {
  return draft && (task.input.from ?? []).length === 0 && !stoppedProposal(task);
}
