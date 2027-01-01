import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitHub } from '../../src/github.js';
import type { GitHubSubscription } from '@sacty/contracts/automation';
const date = '2026-12-01T01:00:01Z';
const repo = 'code.example.org/org/task';
const rule: GitHubSubscription = {
  kind: 'github',
  project: 'p',
  event: 'issue-label',
  match: 'help wanted',
  actors: ['alice'],
};
const issue = {
  id: 300,
  number: 5,
  title: 'First',
  html_url: 'https://' + repo + '/issues/5',
  updated_at: date,
  state: 'open',
  labels: [{ name: rule.match }],
  user: { login: 'alice' },
};
const label = {
  id: 77,
  event: 'labeled',
  label: { name: rule.match },
  created_at: date,
  actor: { login: 'bob' },
};
test('the latest trigger actor and time are distinct from the author or a later edit', async () => {
  const paths: string[] = [];
  const api = createGitHub(async (args) => {
    assert.equal(args[2], 'code.example.org');
    const route = args[3];
    paths.push(route);
    assert.ok(route.startsWith('repos/org/task/issues'));
    return JSON.stringify(
      route.includes('/events?')
        ? [{ ...label, actor: { login: 'alice' } }, label]
        : [issue, { ...issue, pull_request: {} }],
    );
  });
  const found = await api.feed.list(repo, rule, Date.parse(date) - 100);
  assert.equal(found.length, 1);
  assert.equal(found[0].eligible, false);
  assert.equal(found[0].actor, 'bob');
  assert.match(paths[0], /labels=help%20wanted&since=/);
});
test('a requested reviewer must still be selected and a second event page cannot be ignored', async () => {
  const pr = {
    ...issue,
    html_url: 'https://' + repo + '/pull/5',
    requested_reviewers: [{ login: 'team-bot' }],
  };
  const sub: GitHubSubscription = { ...rule, event: 'review-request', match: 'team-bot' };
  let losePage = false;
  const api = createGitHub(async (args) => {
    const route = args[3];
    if (route.includes('/pulls?')) return JSON.stringify([pr, { ...pr, requested_reviewers: [] }]);
    if (route.endsWith('page=1'))
      return JSON.stringify(Array.from({ length: 100 }, (_, id) => ({ id, event: 'unrelated' })));
    if (losePage) throw new Error('rate limit');
    return JSON.stringify([
      {
        id: 202,
        event: 'review_requested',
        requested_reviewer: { login: 'team-bot' },
        created_at: date,
        actor: { login: 'Alice' },
      },
    ]);
  });
  const [found] = await api.feed.list(repo, sub, 0);
  assert.ok(found.eligible);
  assert.equal(found.url, pr.html_url);
  losePage = true;
  await assert.rejects(api.feed.list(repo, sub, 0));
});

test('a missing event does not silence other trusted labels', async () => {
  const next = { ...issue, id: 301, number: 6, html_url: issue.html_url.replace('/5', '/6') };
  const api = createGitHub(async (args) =>
    JSON.stringify(
      args[3].includes('/events?')
        ? args[3].includes('/6/')
          ? [{ ...label, actor: { login: 'alice' } }]
          : []
        : [issue, next],
    ),
  );
  const rows = await api.feed.list(repo, rule, 0);
  assert.deepEqual(
    rows.map((r) => r.eligible),
    [false, true],
  );
});
