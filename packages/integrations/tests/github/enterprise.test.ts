import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHub, type Gh } from '../../src/github.js';
import { pullNumber } from '../../src/github/pull.js';
import { presentName } from '../../src/github/repository.js';
import { endpoint, callApi, createVisible, repoRoute } from '../../src/github/gh.js';

test('identical issue and PR numbers on two servers use disjoint read and write routes', async () => {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push([...args]);
    const host = args[2];
    if (args.includes('.full_name')) return 'HTTP/2 200 OK\n\nTeam/Repo\n';
    return JSON.stringify({
      title: host,
      body: 'sample',
      number: 4,
      state: 'open',
      html_url: 'https://' + host + '/Team/Repo/issues/4',
    });
  };
  const api = createGitHub(gh);
  for (const [repo, host] of [
    ['Team/Repo', 'github.com'],
    ['code.example.org/Team/Repo', 'code.example.org'],
  ]) {
    const before = calls.length;
    assert.equal((await api.issue(repo, 4)).title, host);
    assert.equal(await presentName(gh, repo), repo);
    await callApi(gh, endpoint(repo, 'graphql'), undefined, { query: 'query {viewer{login}}' });
    await createVisible(gh, repoRoute(repo, '/pulls/4/reviews'), { event: 'COMMENT' }, undefined);
    assert.ok(calls.slice(before).every((args) => args[1] === '--hostname' && args[2] === host));
    assert.deepEqual(
      calls.slice(before).map((args) => args[3]),
      ['repos/Team/Repo/issues/4', 'repos/Team/Repo', 'graphql', 'repos/Team/Repo/pulls/4/reviews'],
    );
  }
  assert.throws(() => pullNumber('code.example.org/Team/Repo', 'https://github.com/Team/Repo/pull/4'));
  await assert.rejects(api.issue('other.example/org/Repo', 4));
});

test('the same proposal branch is listed and linked on the configured host only', async () => {
  const { hostedApi } = await import('../../src/contextgit/api.js');
  const { findPull } = await import('../../src/contextgit/pulls.js');
  const received: string[] = [];
  const api = hostedApi(async (route, _signal, _payload, host) => {
    assert.match(route, /^repos\/team\/app\/pulls\?state=all&head=team%3Afeature$/);
    received.push(host ?? 'github.com');
    return [
      {
        number: 4,
        html_url: 'https://' + (host ?? 'github.com') + '/team/app/pull/4',
        state: 'open',
        merged_at: null,
        head: { repo: { full_name: 'team/app' }, sha: 'c'.repeat(40), ref: 'feature' },
        base: { ref: 'main', repo: { full_name: 'team/app' } },
      },
    ];
  });
  for (const prefix of ['', 'code.example.org/']) {
    const pull = await findPull(api, { repository: prefix + 'team/app', target: 'main', branch: 'feature' });
    assert.equal(pull?.url, 'https://' + (prefix || 'github.com/') + 'team/app/pull/4');
  }
  assert.deepEqual(received, ['github.com', 'code.example.org']);
});
test('the exact authenticated line is required and a later reply does not count as a second posting', async () => {
  const { findComment } = await import('../../src/github/review-post.js');
  const message = { body: 'safe <!-- sacty-review:ab12 -->', comments: [{ body: 'line', path: 'a', line: 3 }] };
  const address = {
    github: 'code.example.org/owner/app',
    number: 3,
    head: 'a'.repeat(40),
    url: 'https://code.example.org/owner/app/pull/3',
    base: 'b'.repeat(40),
    branch: 'main',
    ref: 'test',
    writable: true,
    open: true,
    fork: false,
  };
  const line = {
    id: 11,
    original_line: 3,
    side: 'RIGHT',
    user: { id: 12 },
    pull_request_review_id: 14,
    path: 'a',
    body: 'line',
  };
  const gh: Gh = async (args) => {
    assert.equal(args[2], 'code.example.org');
    if (args[3].includes('/reviews?'))
      return JSON.stringify([
        { id: 14, state: 'COMMENTED', commit_id: address.head, user: { id: 12 }, body: message.body },
      ]);
    return JSON.stringify([line, { ...line, id: 19, in_reply_to_id: 11 }]);
  };
  assert.equal(await findComment(gh, address, message, '4'), undefined);
  assert.deepEqual((await findComment(gh, address, message, '12'))?.ids, ['review:14', 'line:11']);
  line.original_line = 4;
  await assert.rejects(findComment(gh, address, message, '12'));
});
