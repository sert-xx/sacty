import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ContextGitError } from '../../src/contextgit.js';
import type { GitHubApi } from '../../src/contextgit.js';
import { findEarlier, propose } from '../../src/contextgit/proposal.js';
import type { Proposal } from '../../src/contextgit/proposal.js';
import { listPulls } from '../../src/contextgit/pulls.js';
import { failsWith, FakeGitHub, remote } from './support.js';

const branch = 'sacty-v2/settings-1';
const moved = 'e'.repeat(40);

function prepare(): { github: FakeGitHub; proposal: Proposal } {
  const github = new FakeGitHub({ 'project.yaml': 'name: stock\n', 'targets.yaml': 'targets: []\n' });
  const proposal: Proposal = {
    repository: remote,
    target: 'main',
    branch,
    base: github.head,
    files: [
      { path: 'project.yaml', text: 'name: shop\n' },
      { path: 'targets.yaml', text: null },
    ],
    title: 'chore: 設定を更新',
    body: '名称の変更に合わせる',
    onlyDefault: true,
  };
  return { github, proposal };
}

/** The error names the pull request or the branch that a person has to look at. */
function changedAt(place: string): (error: unknown) => boolean {
  return (error) =>
    error instanceof ContextGitError && error.code === 'changed' && error.message.startsWith(`${place}: `);
}

function address(number: number): string {
  return `https://github.com/${remote}/pull/${number}`;
}

/** Lets the first matching call fail without any effect. */
function failing(github: FakeGitHub, matches: (path: string, payload?: object) => boolean): GitHubApi {
  let failed = false;
  return (path, signal, payload) => {
    if (failed || !matches(path, payload)) return github.api(path, signal, payload);
    failed = true;
    return Promise.reject(new Error('502'));
  };
}

test('several files and a deletion become one commit on the confirmed version', async () => {
  const { github, proposal } = prepare();
  const { base, title, body } = proposal;
  const created = await propose(github.api, proposal);
  const commit = github.refs.get(`refs/heads/${branch}`);
  assert.deepEqual(created, { url: address(7), state: 'open', branch, target: 'main', commit });

  assert.deepEqual(
    github.writes.map(({ kind }) => kind),
    ['trees', 'commits', 'refs', 'pulls'],
  );
  const [{ tree }] = github.written('trees');
  assert.deepEqual(tree, [
    { path: 'project.yaml', mode: '100644', type: 'blob', content: 'name: shop\n' },
    { path: 'targets.yaml', mode: '100644', type: 'blob', sha: null },
  ]);
  const [{ parents, message }] = github.written('commits');
  assert.deepEqual({ parents, message }, { parents: [base], message: title });
  assert.deepEqual(github.written('pulls'), [{ title, head: branch, base: 'main', body, draft: true }]);
});

test('two confirmations at the same time create one pull request', async () => {
  const { github, proposal } = prepare();
  const [first, second] = await Promise.all([propose(github.api, proposal), propose(github.api, proposal)]);
  assert.deepEqual(first, second);
  assert.equal(github.refs.size, 1);
  assert.equal(github.pulls.length, 1);
});

test('a retry continues from the branch of the failed attempt', async () => {
  const { github, proposal } = prepare();
  const api = failing(github, (path, payload) => path.endsWith('/pulls') && payload !== undefined);
  await assert.rejects(propose(api, proposal), failsWith('write'));
  assert.equal(github.pulls.length, 0);

  assert.equal((await propose(api, proposal)).url, address(7));
  assert.equal(github.written('commits').length, 1);
  assert.equal(github.written('refs').length, 1);
});

test('a failed lookup never passes for a missing branch or pull request', async () => {
  const { github, proposal } = prepare();
  const pulls = failing(github, (path) => path.includes('/pulls?'));
  await assert.rejects(propose(pulls, proposal), failsWith('read'));
  assert.deepEqual(github.writes, []);
  const branches = failing(github, (path) => path.includes('/matching-refs/heads/sacty-v2'));
  await assert.rejects(propose(branches, proposal), failsWith('write'));
  assert.deepEqual(github.written('commits'), []);
});

test('a failed lookup of the target never passes for an update, unlike a branch that is gone', async () => {
  const { github, proposal } = prepare();
  const api = failing(github, (path) => path.endsWith('/matching-refs/heads/main'));
  await assert.rejects(propose(api, proposal), failsWith('read'));
  assert.deepEqual(github.writes, []);
  // Nothing has changed, so the same confirmation is still good.
  assert.equal((await propose(api, proposal)).url, address(7));

  const gone = prepare();
  const without: GitHubApi = async (path, signal, payload) => {
    const reply = await gone.github.api(path, signal, payload);
    return path.endsWith('/matching-refs/heads/main') ? [] : reply;
  };
  await assert.rejects(propose(without, gone.proposal), failsWith('conflict'));
  assert.deepEqual(gone.github.writes, []);
});

test('an earlier pull request is found after a merge and only with the same content', async () => {
  const { github, proposal } = prepare();
  assert.equal(await findEarlier(github.api, proposal), undefined);
  const created = await propose(github.api, proposal);
  github.finish(true);
  const merged = { ...created, state: 'merged' };
  assert.deepEqual(await findEarlier(github.api, proposal), { ...merged, base: proposal.base });
  assert.deepEqual(await propose(github.api, proposal), merged);

  const written = github.writes.filter(({ kind }) => kind !== 'trees').length;
  const others: Partial<Proposal>[] = [
    { files: [{ path: 'project.yaml', text: 'name: other\n' }] },
    { base: moved },
    { title: 'chore: 別の変更' },
  ];
  for (const other of others) {
    await assert.rejects(propose(github.api, { ...proposal, ...other }), changedAt(address(7)));
  }
  // Somebody adds a commit to it, or gives it another destination.
  const [pull] = github.pulls;
  const { sha } = pull.head;
  pull.head.sha = moved;
  await assert.rejects(propose(github.api, proposal), changedAt(address(7)));
  await assert.rejects(findEarlier(github.api, proposal), changedAt(address(7)));
  pull.head.sha = sha;
  pull.base.ref = 'release';
  await assert.rejects(propose(github.api, proposal), changedAt(address(7)));
  assert.equal(github.writes.filter(({ kind }) => kind !== 'trees').length, written);
});

test('a branch of the same name with other content is refused', async () => {
  const { github, proposal } = prepare();
  await propose(github.api, { ...proposal, files: [{ path: 'project.yaml', text: 'name: other\n' }] });
  github.pulls.length = 0;
  await assert.rejects(propose(github.api, proposal), changedAt(branch));
  assert.equal(github.pulls.length, 0);
});

test('a fork is ignored and a renamed repository is refused', async () => {
  const { github, proposal } = prepare();
  await propose(github.api, proposal);
  const [pull] = github.pulls;
  for (const repo of [{ full_name: 'example/fork' }, null]) {
    pull.head.repo = repo;
    assert.equal(await findEarlier(github.api, proposal), undefined);
  }

  const renamed = { full_name: 'example/renamed' };
  Object.assign(pull, { html_url: 'https://github.com/example/renamed/pull/7' });
  pull.head.repo = renamed;
  pull.base.repo = renamed;
  await assert.rejects(propose(github.api, proposal), failsWith('read'));
  assert.equal(github.written('pulls').length, 1);
});

test('the version and the default branch are checked before every visible step', async () => {
  const outdated = prepare();
  outdated.github.head = moved;
  await assert.rejects(propose(outdated.github.api, outdated.proposal), failsWith('conflict'));
  assert.deepEqual(outdated.github.writes, []);

  const other = prepare();
  other.github.defaultBranch = 'develop';
  await assert.rejects(propose(other.github.api, other.proposal), failsWith('conflict'));
  assert.deepEqual(other.github.writes, []);
  // The rules can be on any branch that the operator has chosen.
  await propose(other.github.api, { ...other.proposal, onlyDefault: false });

  for (const [step, code] of [
    ['commits', 'conflict'],
    ['refs', 'interrupted'],
  ] as const) {
    const { github, proposal } = prepare();
    const api: GitHubApi = async (path, signal, payload) => {
      const reply = await github.api(path, signal, payload);
      if (path.endsWith(`/git/${step}`)) github.head = moved;
      return reply;
    };
    await assert.rejects(propose(api, proposal), failsWith(code));
    assert.equal(github.refs.size, step === 'refs' ? 1 : 0);
    assert.equal(github.pulls.length, 0);
  }
});

test('an open pull request counts before a closed one', async () => {
  const { github, proposal } = prepare();
  await propose(github.api, proposal);
  const [first] = github.pulls;
  github.pulls.unshift({ ...first, number: 8, state: 'closed', html_url: address(8) });
  assert.equal((await propose(github.api, proposal)).url, address(7));
  github.pulls.push({ ...first, number: 6, html_url: address(6), head: { ...first.head, ref: 'fix/stock' } });

  const wanted = { repository: remote, target: 'main', prefix: 'sacty-v2/settings-' };
  const listed = await listPulls(github.api, wanted);
  assert.deepEqual(
    listed.map(({ url, state }) => [url, state]),
    [
      [address(8), 'closed'],
      [address(7), 'open'],
    ],
  );
  assert.deepEqual(await listPulls(github.api, { ...wanted, target: 'release' }), []);
});

test('an unclear change is refused before anything is contacted', async () => {
  const { github, proposal } = prepare();
  const [file] = proposal.files;
  for (const change of [{ files: [] }, { files: [file, file] }, { branch: 'main' }]) {
    await assert.rejects(propose(github.api, { ...proposal, ...change }), failsWith('policy'));
  }
  assert.deepEqual([github.reads, github.writes], [[], []]);
});
