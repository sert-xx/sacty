/**
 * Which posts on a pull request are about the published version, and which ones only a
 * person can settle. The end of a review and every later look have to agree on that.
 */
import { digest } from '@sacty/contracts/digest';
import type { PullComment, PullFeed, PullReview } from '@sacty/contracts/task';

/** What a person can do. Every reason to leave the rest to them ends with it. */
export const advice = 'PR を確認し、必要なら修正を依頼してください。';

/** Why a person is asked about the requests that `findEarlier` returns. */
export const earlierNote = `前の版か、対象の版を確認できない変更の要求が残っています。今の版に当てはまるかは、自動では判断も修正もしていません。${advice}`;

/** Whether somebody with a say in the repository has said something about exactly this version. */
export function concerns(post: PullComment, version: string): boolean {
  const { body, head = version, outdated, request_changes, trusted } = post;
  if (!trusted || outdated === true || head !== version) return false;
  return body.trim() !== '' || request_changes === true;
}

/** An edit gives another key, so that the new text is read as well. */
export function keyOf({ body, id, updated_at }: PullComment): string {
  return digest([id, updated_at, body]);
}

/**
 * Whether the posts of a review need nothing more. A review that has not finished
 * has not answered them. One that waits for its repair or for a person leaves them
 * open until another version has replaced this one.
 */
export function isSettled({ head, phase }: PullReview, current: string): boolean {
  if (phase === 'clear' || phase === 'applied') return true;
  return (phase === 'fix' || phase === 'attention') && head !== current;
}

/**
 * The requests for changes by people with a say in the repository that are not about
 * exactly this version. Nobody but a person can tell whether they still apply. What
 * is already among the `seen` ones of the review is left out, so nobody is asked twice.
 */
export function findEarlier({ comments, head }: PullFeed, { seen }: PullReview): PullComment[] {
  const known = new Set(seen);
  return comments.filter((post) => {
    const requested = post.trusted && post.request_changes === true;
    return requested && !concerns(post, head) && !known.has(keyOf(post));
  });
}

/**
 * The review once a person is asked about requests that it may not receive. They join
 * its open posts only after it has ended, so they reach no worker. Another round of the
 * same version asks again, and the revision of a person settles them.
 */
export function withEarlier(review: PullReview, requests: readonly PullComment[]): PullReview {
  const { comments, head, phase, seen, summary } = review;
  return {
    ...review,
    // The posts of an unfinished review have to stay open for the next version as well.
    phase: phase === 'incomplete' ? phase : 'attention',
    summary: summary.startsWith(earlierNote) ? summary : `${earlierNote}${summary}`,
    seen: [...seen, ...requests.map(keyOf)],
    // What this review has settled must not be opened again.
    comments: [...(isSettled(review, head) ? [] : comments), ...requests],
  };
}
