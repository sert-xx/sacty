import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Publication } from '@sacty/contracts/backend';
import { rejectedAppend, appendOnGitHub } from '../src/github-append.js';

const host = 'code.example.org';
const name = 'owner/repo';
const url = 'https://' + host + '/' + name;
const comparison = 'a'.repeat(40),
  base = 'b'.repeat(40);
const ref = 'feature/one';
const update: Publication = {
  branch: 'stable',
  github: host + '/' + name,
  id: '1'.repeat(32),
  message: 'title\n\ndetails',
  base,
  patch: 'diff',
  title: 'test',
  issue: 0,
  body: '',
  previous: { head: base, number: 23, append: { ref, comparison } },
};
const changes = { additions: [{ path: 'lib/output.ts', contents: 'YQ==' }], deletions: [] };
function given() {
  const repo = { id: 42, html_url: url, archived: false, default_branch: 'main', permissions: { push: true } };
  const pr = {
    state: 'open',
    merged: false,
    number: 23,
    html_url: url + '/pull/23',
    base: { repo: { id: 42 }, ref: 'stable', sha: comparison },
    head: { repo: { id: 42 }, ref, sha: base },
  };
  const writes: string[] = [];
  let before = 0;
  const execute = () =>
    appendOnGitHub(
      async (args, body) => {
        assert.deepEqual(args.slice(0, 3), ['api', '--hostname', host]);
        if (args[3] === 'repos/' + name) return JSON.stringify(repo);
        if (args[3] === 'repos/' + name + '/pulls/23') return JSON.stringify(pr);
        assert.equal(args[3], 'graphql');
        assert.equal(before, 1);
        assert.ok(body);
        writes.push(body);
        return JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: 'd'.repeat(40) } } } });
      },
      update,
      changes,
      () => before++,
    );
  return { pr, repo, writes, execute };
}
test('an enterprise append targets one existing branch and requires its exact old head', async () => {
  const { writes, execute } = given();
  assert.equal(await execute(), 'd'.repeat(40));
  assert.equal(writes.length, 1);
  const {
    variables: { input },
  } = JSON.parse(writes[0]);
  assert.equal(input.expectedHeadOid, base);
  assert.deepEqual(input.branch, { repositoryNameWithOwner: name, branchName: ref });
  assert.deepEqual(input.fileChanges, changes);
});
test('fork, renamed, closed, changed, default or read-only targets cannot be appended to', async () => {
  for (const mutate of [
    ({ pr }) => {
      pr.head.repo.id++;
    },
    ({ pr }) => {
      pr.base.repo.id++;
    },
    ({ repo }) => {
      repo.html_url += 'x';
    },
    ({ pr }) => {
      pr.state = 'closed';
    },
    ({ pr }) => {
      pr.merged = true;
    },
    ({ pr }) => {
      pr.head.sha = comparison;
    },
    ({ pr }) => {
      pr.base.sha = base;
    },
    ({ pr }) => {
      pr.head.ref = 'other';
    },
    ({ repo }) => {
      repo.default_branch = ref;
    },
    ({ repo }) => {
      repo.permissions.push = false;
    },
    ({ repo }) => {
      repo.archived = true;
    },
  ] as ((input: ReturnType<typeof given>) => void)[]) {
    const sample = given();
    mutate(sample);
    await assert.rejects(sample.execute());
    assert.equal(sample.writes.length, 0);
  }
});

test('only explicit server rejections prove no visible write', () => {
  assert.equal(rejectedAppend(JSON.stringify({ errors: [{ type: 'FORBIDDEN' }] })), true);
  assert.equal(rejectedAppend(JSON.stringify({ errors: [{ extensions: { code: 'undefinedField' } }] })), true);
  for (const data of [
    'missing',
    '{}',
    JSON.stringify({ errors: [{ type: 'INTERNAL' }] }),
    JSON.stringify({ data: { createCommitOnBranch: {} }, errors: [{ type: 'FORBIDDEN' }] }),
  ])
    assert.equal(rejectedAppend(data), false);
});
