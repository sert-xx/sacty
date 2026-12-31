import assert from 'node:assert/strict';
import test from 'node:test';

import type { Event } from '@sacty/contracts/store';
import { ActionKind } from '@sacty/contracts/task';

import { attribute } from '../../src/task.js';
import { newTask } from './support.js';

const creator = { id: 'a', name: '依頼者', source: 'oidc' };
const author = { id: 'b', name: 'issue-author', source: 'github' };
const reviewer = { id: 'c', name: '確認者', source: 'oidc' };

function event(revision: number, kind: string): Event {
  return { revision, at: revision, kind, detail: '操作した人は別の人です' };
}

test('an event names the person of its own revision only', () => {
  const task = newTask({ created_by: creator, issue_author: author, acts: [{ revision: 3, by: reviewer }] });
  const events = [event(1, 'created'), event(2, 'candidate'), event(3, 'revise'), event(4, 'observed')];
  const history = attribute(events, task);
  assert.deepEqual(
    history.map(({ by }) => by),
    [undefined, undefined, reviewer, undefined],
  );
  assert.deepEqual(
    history.map(({ revision, detail }) => ({ revision, detail })),
    events.map(({ revision, detail }) => ({ revision, detail })),
  );
});

test('an operation without a record stays unknown instead of being credited to anyone', () => {
  const kinds = [...Object.values(ActionKind), 'feedback', 'sharing', 'published', 'page_pending'];
  const events = kinds.map((kind, i) => event(i + 2, kind));
  const earlier = newTask({ created_by: creator, issue_author: author });
  for (const { kind, by } of attribute(events, earlier)) assert.equal(by, null, kind);

  // The scheduler publishes such a task on its own, and only a person looks at its pull request.
  const own = ['publishing', 'published', 'pr_checked'].map((kind, i) => event(i + 2, kind));
  assert.deepEqual(
    attribute(own, newTask({ pr_first: true })).map(({ by }) => by),
    [undefined, undefined, null],
  );

  // The first recorded operation says nothing about those before it.
  const [first, second] = attribute(events, { acts: [{ revision: 3, by: reviewer }] });
  assert.deepEqual([first.by, second.by], [null, reviewer]);
});
