import assert from 'node:assert/strict';
import test from 'node:test';

import { maxPullCommentLength, maxPullComments } from '@sacty/contracts/job';
import type { OtherPost, PullComment, PullFeed, PullReview, Task } from '@sacty/contracts/task';

import { keyOf, withEarlier } from '../../src/pulls/posts.js';
import { pullPosts } from '../../src/records/pull-posts.js';
import { newTask } from '../support.js';

const head = 'a'.repeat(40);
const previous = 'b'.repeat(40);

const post = (id: string, parts: Partial<PullComment> = {}): PullComment => ({
  id,
  kind: 'comment',
  author: 'dev',
  body: `${id} の本文`,
  url: 'https://github.com/example/stock/pull/1#issuecomment-1',
  updated_at: '2026-01-02T03:04:05Z',
  trusted: true,
  ...parts,
});
const feed = (...comments: PullComment[]): PullFeed => ({
  head,
  status: 'open',
  draft: true,
  ci: 'success',
  comments,
  partial: false,
});
/** Like the end of a round that has received these posts. */
const review = (comments: PullComment[], parts: Partial<PullReview> = {}): PullReview => ({
  head,
  round: 1,
  phase: 'clear',
  summary: '',
  seen: comments.map(keyOf),
  comments,
  ci: 'success',
  ...parts,
});
const published = (parts: Partial<Task>): Task => ({
  ...newTask(),
  revision: 1,
  created: 0,
  updated: 0,
  state: 'published',
  pr_first: true,
  pr_head: head,
  pr_status: 'open',
  ...parts,
});

const reasons = (posts: readonly OtherPost[] = []) => posts.map(({ id, reason }) => [id, reason]);
const request = post('request', { kind: 'review', head: previous, request_changes: true });

test('only a pull request that decides about the change has posts to tell apart', () => {
  assert.equal(pullPosts(published({})), undefined);
  assert.equal(pullPosts(published({ pr_first: undefined, pr_feed: feed(post('a')) })), undefined);
  const posts = pullPosts(published({ pr_feed: feed(post('a'), request) }));
  assert.deepEqual(posts, {
    received: [],
    pending: [{ id: 'a', reason: 'unreviewed' }],
    excluded: [{ id: 'request', reason: 'elsewhere' }],
  });
});

test('every post tells whether the review has received it, and why not', () => {
  const used = post('used', { head });
  const before = post('edited');
  const settled = post('settled');
  const handled = post('handled', { head: previous });
  const comments = [
    used,
    { ...before, body: '書き直した' },
    settled,
    post('late'),
    post('empty', { body: ' \n' }),
    // A review receives this one as well, although it has no text.
    post('demand', { body: '', request_changes: true }),
    post('refused', { trusted: false, permission: 'refused' }),
    post('failed', { trusted: false, permission: 'failed' }),
    post('unasked', { trusted: false }),
    post('old', { head: previous }),
    post('moved', { outdated: true }),
    handled,
  ];
  const seen = [used, before, settled, handled].map(keyOf);
  const task = published({ pr_feed: feed(...comments), pr_review: review([used, before], { seen }) });
  const posts = pullPosts(task);
  assert.deepEqual(posts?.received, [{ id: 'used' }, { id: 'edited', since: 'edited' }]);
  assert.deepEqual(reasons(posts?.pending), [
    ['edited', 'edited'],
    ['settled', 'seen'],
    ['late', 'late'],
    ['empty', 'empty'],
    ['demand', 'late'],
  ]);
  assert.deepEqual(reasons(posts?.excluded), [
    ['refused', 'refused'],
    ['failed', 'failed'],
    ['unasked', 'unasked'],
    ['old', 'elsewhere'],
    ['moved', 'outdated'],
    ['handled', 'seen'],
  ]);
});

test('a full review does not claim that the posts it has left out came later', () => {
  const received = Array.from({ length: maxPullComments }, (_, i) => post(`post-${i}`));
  const pr_feed = feed(...received, post('more'));
  const posts = pullPosts(published({ pr_feed, pr_review: review(received) }));
  assert.equal(posts?.received.length, maxPullComments);
  assert.deepEqual(reasons(posts?.pending), [['more', 'crowded']]);
});

test('a request that only a person was asked about never looks like one that a worker has read', () => {
  const current = post('current');
  const pr_feed = feed(current, request, post('new'));
  const asked = (phase: PullReview['phase']) =>
    pullPosts(published({ pr_feed, pr_review: withEarlier(review([current], { phase }), [request]) }));

  const open = asked('incomplete');
  assert.deepEqual(open?.received, [{ id: 'current' }]);
  assert.deepEqual(reasons(open?.pending), [
    ['request', 'asked'],
    ['new', 'crowded'],
  ]);
  // The request replaces what a finished review has received.
  const settled = asked('clear');
  assert.deepEqual(settled?.received, []);
  assert.deepEqual(reasons(settled?.pending), [
    ['current', 'seen'],
    ['request', 'asked'],
    ['new', 'crowded'],
  ]);
});

test('a post of the version before is only taken for seen if its review has finished', () => {
  const kept = post('kept');
  const reasonAfter = (phase: PullReview['phase'], parts: Partial<Task> = {}) => {
    const pr_review = review([kept], { head: previous, phase });
    const posts = pullPosts(published({ pr_feed: feed(kept), pr_review, ...parts }));
    assert.deepEqual(posts?.received, [{ id: 'kept' }], phase);
    return posts?.pending[0].reason;
  };
  for (const phase of ['clear', 'attention', 'fix', 'applied'] as const) {
    assert.equal(reasonAfter(phase), 'seen', phase);
  }
  // The next review receives it again.
  assert.equal(reasonAfter('incomplete'), 'unreviewed');
  assert.equal(reasonAfter('applied', { state: 'running', pr_head: undefined }), 'seen');
});

test('a received post tells whether its text was cut, and what has become of it', () => {
  const long = post('long', { body: '在'.repeat(maxPullCommentLength) });
  const part = post('part', { truncated: true });
  const gone = post('gone');
  const pr_review = review([long, part, gone]);
  assert.deepEqual(pullPosts(published({ pr_feed: feed(long, part), pr_review }))?.received, [
    { id: 'long', cut: true },
    { id: 'part', cut: true },
    { id: 'gone', since: 'gone' },
  ]);
  // Without a look, nobody knows what has become of them.
  assert.deepEqual(pullPosts(published({ pr_review: review([gone]) }))?.received, [{ id: 'gone' }]);
});

test('the latest posts come first', () => {
  const [first, second] = ['01', '02'].map((hour) => post(hour, { updated_at: `2026-01-02T${hour}:00:00Z` }));
  const posts = pullPosts(published({ pr_feed: feed(first, second), pr_review: review([first, second]) }));
  assert.deepEqual(posts?.received, [{ id: '02' }, { id: '01' }]);
});
