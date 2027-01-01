import { maxPullComments } from '@sacty/contracts/job';
import type {
  PostReason,
  PullComment,
  PullFeed,
  PullPosts,
  PullReview,
  ReceivedPost,
  Task,
} from '@sacty/contracts/task';

import { countUnread } from '../engine/pull-input.js';
import { concerns, isSettled, keyOf } from '../pulls/posts.js';

/**
 * Tells the posts that the last review has received from all others, and why it has not
 * received those. For display only: `considerPull` decides what a review takes, and
 * this only reads what it has stored. Undefined without any record of a pull request.
 */
export function pullPosts(task: Task): PullPosts | undefined {
  const { pr_feed: feed, pr_first: first, pr_head: version, pr_review: review } = task;
  if (first !== true || (feed === undefined && review === undefined)) return undefined;
  const received = review === undefined ? [] : receivedBy(review);
  const posts: PullPosts = { received: [], pending: [], excluded: [] };
  if (review !== undefined) {
    posts.received = latestFirst(received).map((post) => describeReceived(post, review, feed));
  }
  const taken = new Set(review?.head === version ? received.map(keyOf) : []);
  for (const post of latestFirst(feed?.comments ?? [])) {
    if (taken.has(keyOf(post))) continue;
    const found = obstacle(post, version);
    const reason = reasonOf(post, found, task);
    const open = found === undefined || found === 'empty' || reason === 'asked';
    posts[open ? 'pending' : 'excluded'].push({ id: post.id, reason });
  }
  return posts;
}

/** The others among its posts were only put to a person. */
function receivedBy({ comments, head }: PullReview): PullComment[] {
  return comments.filter((post) => concerns(post, head));
}

/** Why the review of the published version has not received a post of the feed. */
function reasonOf(
  post: PullComment,
  found: PostReason | undefined,
  { pr_head: version, pr_review: review }: Task,
): PostReason {
  if (review === undefined) return found ?? 'unreviewed';
  const { comments, head, seen } = review;
  const key = keyOf(post);
  const listed = comments.some((other) => keyOf(other) === key);
  if (post.trusted && listed && head === version) return 'asked';
  // The next review receives the posts again that an unfinished one has left open.
  const left = listed && !isSettled(review, version ?? '');
  if (post.trusted && seen.includes(key) && !left) return 'seen';
  if (found !== undefined) return found;
  if (head !== version) return 'unreviewed';
  if (comments.some(({ id }) => id === post.id)) return 'edited';
  // Requests for a person can have replaced what the review had received.
  const received = receivedBy(review).length;
  return received === comments.length && received < maxPullComments ? 'late' : 'crowded';
}

/** What keeps a post from any review of a version. Undefined if a review may receive it. */
function obstacle(post: PullComment, version = ''): PostReason | undefined {
  if (concerns(post, version)) return undefined;
  const { head = version, outdated, permission = 'unasked', trusted } = post;
  if (!trusted) return permission;
  if (head !== version) return 'elsewhere';
  return outdated === true ? 'outdated' : 'empty';
}

function describeReceived(post: PullComment, review: PullReview, feed: PullFeed | undefined): ReceivedPost {
  const entry: ReceivedPost = { id: post.id };
  // The rule that has cut the text for the workers also tells it here.
  if (countUnread({ ...review, comments: [post] }) > 0) entry.cut = true;
  if (feed === undefined) return entry;
  const now = feed.comments.find(({ id }) => id === post.id);
  if (now === undefined) entry.since = 'gone';
  else if (keyOf(now) !== keyOf(post)) entry.since = 'edited';
  return entry;
}

function latestFirst(posts: readonly PullComment[]): PullComment[] {
  return posts.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at));
}
