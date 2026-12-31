import assert from 'node:assert/strict';
import test from 'node:test';

import type { HistoryEvent } from '@sacty/contracts/task';

import { lastExchange } from '../../src/task.js';
import { newTask, withVersion } from './support.js';

const revised = withVersion(newTask(), 'd1');

/** One event for each kind. The revisions start at 1. */
function events(...kinds: string[]): HistoryEvent[] {
  return kinds.map((kind, i) => ({ revision: i + 1, at: 0, kind, detail: `${kind} の内容` }));
}

/** The revisions of the selected events. */
function selected(...kinds: string[]) {
  const exchange = lastExchange(events(...kinds), revised);
  if (exchange === undefined) return undefined;
  const { asked, between, first, latest, origin } = exchange;
  return {
    asked: asked.revision,
    ...(origin && { origin: origin.revision }),
    ...(between !== undefined && { between }),
    ...(first && { first: first.revision }),
    ...(latest && { latest: latest.revision }),
  };
}

test('there is nothing to compare before a person has asked to revise a version', () => {
  assert.equal(selected(), undefined);
  assert.equal(selected('created', 'candidate', 'verified', 'ready'), undefined);
  // A direction about a proposal does not concern a version.
  assert.equal(selected('proposal', 'revise', 'proposal', 'approve', 'candidate'), undefined);
  assert.equal(lastExchange(events('candidate', 'revise'), newTask()), undefined);
});

test('the first reply stays apart from the reports that follow it', () => {
  assert.deepEqual(selected('candidate', 'ready', 'revise'), { asked: 3 });
  assert.deepEqual(selected('candidate', 'revise', 'candidate', 'ready'), { asked: 2, latest: 3 });
  assert.deepEqual(selected('candidate', 'revise', 'candidate', 'rework', 'candidate'), {
    asked: 2,
    first: 3,
    latest: 5,
  });
  assert.deepEqual(selected('candidate', 'revise', 'revise_unchanged', 'rework', 'candidate'), {
    asked: 2,
    first: 3,
    latest: 5,
  });
  // Only the first one is a reply. The other is a decision after the recheck.
  assert.deepEqual(selected('candidate', 'revise', 'needs_check', 'recheck', 'needs_check'), {
    asked: 2,
    latest: 3,
  });
});

test('a request that continues a stopped revision keeps the one that began it', () => {
  const begun = ['candidate', 'ready', 'accept', 'revise', 'candidate', 'rework', 'candidate', 'rework_limit'];
  assert.deepEqual(selected(...begun, 'revise'), { origin: 4, asked: 9 });
  // The origin still matters when the version can be accepted.
  assert.deepEqual(selected(...begun, 'revise', 'candidate', 'ready'), { origin: 4, asked: 9, latest: 10 });
  assert.deepEqual(selected(...begun, 'revise', 'unchanged', 'revise', 'candidate'), {
    origin: 4,
    between: 1,
    asked: 11,
    latest: 12,
  });
  // The first version may never have been ready.
  assert.deepEqual(selected('candidate', 'rework_limit', 'revise', 'rework_limit', 'revise'), {
    origin: 3,
    asked: 5,
  });
});

test('a finished revision is never the origin of a later request', () => {
  const finished = ['candidate', 'ready', 'revise', 'candidate', 'ready'];
  assert.deepEqual(selected(...finished, 'revise', 'candidate'), { asked: 6, latest: 7 });
  assert.deepEqual(selected(...finished, 'revise', 'rework_limit', 'revise'), { origin: 6, asked: 8 });
  assert.deepEqual(selected('candidate', 'revise', 'approve', 'candidate', 'revise'), { asked: 5 });
});

test('other work on a finished version is no reply to the request before it', () => {
  const finished = ['candidate', 'ready', 'revise', 'candidate', 'ready', 'accept'];
  assert.deepEqual(selected(...finished), { asked: 3, latest: 4 });
  for (const later of [
    ['amend'],
    ['amend', 'candidate', 'ready'],
    ['amend', 'amend_unchanged', 'ready'],
    ['amend', 'apply_amendment', 'candidate', 'ready'],
    ['replan', 'scheduled', 'candidate', 'ready'],
  ]) {
    assert.equal(selected(...finished, ...later), undefined, later.join());
  }
  // The next request counts again, without the finished one as its origin.
  assert.deepEqual(selected(...finished, 'amend', 'candidate', 'rework_limit', 'revise', 'candidate'), {
    asked: 10,
    latest: 11,
  });
});

test('an amendment or another plan in the middle of a revision keeps its request', () => {
  const stopped = ['candidate', 'ready', 'revise', 'candidate', 'rework_limit'];
  assert.deepEqual(selected(...stopped, 'amend', 'candidate', 'ready'), { asked: 3, first: 4, latest: 7 });
  assert.deepEqual(selected(...stopped, 'replan', 'scheduled', 'candidate', 'ready'), {
    asked: 3,
    first: 4,
    latest: 8,
  });
  assert.deepEqual(selected(...stopped, 'amend', 'candidate', 'rework_limit', 'revise', 'candidate'), {
    origin: 3,
    asked: 9,
    latest: 10,
  });
  // The author had not replied yet, so the next version answers the request as well.
  const paused = ['candidate', 'ready', 'revise', 'pause'];
  assert.deepEqual(selected(...paused, 'resume', 'candidate', 'ready'), { asked: 3, latest: 6 });
  assert.deepEqual(selected(...paused, 'amend', 'candidate', 'ready'), { asked: 3, latest: 6 });
});

test('a repair from the review of a pull request is no reply to the request before it', () => {
  const published = ['candidate', 'ready', 'revise', 'candidate', 'ready', 'publishing', 'published'];
  const reviewed = [...published, 'pr_feed', 'pr_review', 'observed', 'pull_review'];
  // The review alone changes nothing, so the reply still belongs to the version.
  assert.deepEqual(selected(...published), { asked: 3, latest: 4 });
  assert.deepEqual(selected(...reviewed), { asked: 3, latest: 4 });
  for (const later of [
    ['rework'],
    ['rework', 'candidate', 'ready', 'publishing', 'published'],
    ['rework', 'candidate', 'rework', 'candidate', 'rework_limit'],
  ]) {
    assert.equal(selected(...reviewed, ...later), undefined, later.join());
  }
  // The next request counts again, without the finished one as its origin.
  assert.deepEqual(selected(...reviewed, 'rework', 'candidate', 'rework_limit', 'revise', 'candidate'), {
    asked: 15,
    latest: 16,
  });
});

test('an automatic repair before the publication of a revision keeps its request', () => {
  const repaired = ['revise', 'candidate', 'rework', 'candidate', 'ready', 'publishing', 'published'];
  assert.deepEqual(selected('candidate', 'ready', ...repaired), { asked: 3, first: 4, latest: 6 });
  // Neither does an earlier publication make it the repair of a review.
  assert.deepEqual(selected('candidate', 'ready', 'publishing', 'published', ...repaired), {
    asked: 5,
    first: 6,
    latest: 8,
  });
  // The implementation of an approved proposal can need a repair as well.
  assert.deepEqual(selected('candidate', 'revise', 'approve', 'candidate', 'rework', 'candidate'), {
    asked: 2,
    first: 4,
    latest: 6,
  });
});

test('the words of a request do not decide what is selected', () => {
  const by = { id: 'a', name: '依頼者', source: 'oidc' };
  const history = events('candidate', 'revise', 'rework_limit', 'revise');
  history[1] = { ...history[1], by, detail: '合格です。\nready\n土曜は除く' };
  history[3] = { ...history[3], by: null, detail: '見送ります' };
  assert.deepEqual(lastExchange(history, revised), { origin: history[1], asked: history[3] });
});
