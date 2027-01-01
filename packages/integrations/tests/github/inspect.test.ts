import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Task } from '@sacty/contracts/task';

import { createGitHub, GitHubError, headBranch } from '../../src/github.js';
import type { Gh, GitHubFailure, PullRequest, Release } from '../../src/github.js';
import { base, base64, createProject, createTask, createVersion, failsWith, repo, taskId } from './support.js';

const head = 'd'.repeat(40);
const other = 'e'.repeat(40);
const branch = headBranch({ id: taskId, issue: 1 });
const link = `https://github.com/${repo}/pull/2`;

// The names that Git itself gives to these contents.
const versionOne = '83baae61804e65cc73a7201a7252750c76066a30';
const versionTwo = '1f7a7a472abf3dd9643fd615f6da379c4acb3e3a';
const hello = 'ce013625030ba8dba906f756967f9e9ca394464a';
const empty = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

const version = createVersion({
  'src/a.ts': { data: base64('version 2\n') },
  'src/d.ts': null,
  'src/new/tool.sh': { data: base64('hello\n'), executable: true },
});

const baseRoot = '1'.repeat(40);
const headRoot = '2'.repeat(40);
const baseSource = '3'.repeat(40);
const headSource = '4'.repeat(40);
const added = '5'.repeat(40);
const docs = '6'.repeat(40);

function file(path: string, sha: string, mode = '100644'): object {
  return { path, type: 'blob', mode, sha };
}

function directory(path: string, sha: string): object {
  return { path, type: 'tree', mode: '040000', sha };
}

function createRelease(task: Partial<Task> = {}, overrides: Partial<Release> = {}): Release {
  const published: Partial<Task> = { state: 'published', pr_first: true, published_url: link };
  return {
    task: createTask(version, { ...published, ...task }),
    project: createProject(),
    version,
    ...overrides,
  };
}

/** GitHub after a publication. It answers nothing else, neither a write nor a look at a branch. */
class Published {
  commit = { parents: [base], message: `fix: 在庫の修正\n\nSacty-Task: ${taskId}` };
  /** The unchanged directory is not among them, because nobody has to read it. */
  trees: Record<string, object[]> = {
    [baseRoot]: [directory('docs', docs), directory('src', baseSource)],
    [headRoot]: [directory('docs', docs), directory('src', headSource)],
    [baseSource]: [file('a.ts', versionOne), file('d.ts', empty), file('keep.ts', hello)],
    [headSource]: [file('a.ts', versionTwo), file('keep.ts', hello), directory('new', added)],
    [added]: [file('tool.sh', hello, '100755')],
  };
  truncated = false;
  pull: Record<string, unknown> = {
    number: 2,
    html_url: link,
    state: 'open',
    merged: false,
    draft: true,
  };
  from: Record<string, unknown> = {
    ref: branch,
    sha: head,
    repo: { html_url: `https://github.com/${repo}` },
  };
  into: Record<string, unknown> = { ref: 'main' };
  /** Fields of the pull request in the list for its branch. */
  listed: Record<string, unknown> = {};

  readonly gh: Gh = async (args, { input } = {}) => {
    assert.equal(input, undefined, 'wrote to GitHub');
    if (args[0] === 'pr') return JSON.stringify([this.list()]);
    const [command, option, host, path = '', ...rest] = args;
    assert.deepEqual([command, option, host, rest], ['api', '--hostname', 'github.com', []]);
    assert.ok(path.startsWith(`repos/${repo}/`), path);
    return JSON.stringify(this.read(path.slice(`repos/${repo}/`.length)));
  };

  read(route: string): unknown {
    if (route === 'pulls/2') return { ...this.pull, head: this.from, base: this.into };
    const [, kind, sha = ''] = /^git\/(commits|trees)\/([0-9a-f]{40})$/.exec(route) ?? [];
    if (kind === 'trees' && sha in this.trees) {
      return { sha, truncated: this.truncated, tree: this.trees[sha] };
    }
    assert.equal(kind, 'commits', route);
    if (sha === base) return { sha, tree: { sha: baseRoot }, parents: [], message: 'base' };
    const { parents, message } = this.commit;
    return { sha, tree: { sha: headRoot }, parents: parents.map((parent) => ({ sha: parent })), message };
  }

  list(): object {
    return {
      number: 2,
      url: link,
      headRefName: branch,
      headRefOid: head,
      baseRefName: 'main',
      isCrossRepository: false,
      isDraft: true,
      state: 'OPEN',
      ...this.listed,
    };
  }

  inspect(release: Release = createRelease(), url = link): Promise<PullRequest> {
    return createGitHub(this.gh).inspectPullRequest(release, url);
  }
}

const states: [pull: Record<string, unknown>, status: PullRequest['status']][] = [
  [{ state: 'open', merged: false, draft: true }, 'open'],
  // Somebody has marked it as ready for a review. That approves nothing.
  [{ state: 'open', merged: false, draft: false }, 'open'],
  [{ state: 'closed', merged: false, draft: true }, 'closed'],
  [{ state: 'closed', merged: true, draft: false }, 'merged'],
];

test('the published version is followed until its merge, without its branch and without a write', async () => {
  for (const [pull, status] of states) {
    for (const task of [{}, { pr_head: head }, { state: 'publishing' }] satisfies Partial<Task>[]) {
      const remote = new Published();
      Object.assign(remote.pull, pull);
      const { draft } = pull;
      assert.deepEqual(await remote.inspect(createRelease(task)), { head, status, draft });
    }
  }
});

test('only what GitHub calls a draft counts as one, and the status does not depend on it', async () => {
  for (const [draft, expected] of [
    [true, true],
    [false, false],
    [undefined, false],
  ] as const) {
    const remote = new Published();
    remote.pull.draft = draft;
    assert.deepEqual(await remote.inspect(), { head, status: 'open', draft: expected });
  }
});

test('GitHub ignores the letter case of a repository', async () => {
  const remote = new Published();
  remote.pull.html_url = link.replace(repo, repo.toUpperCase());
  remote.from.repo = { html_url: `https://github.com/${repo.toUpperCase()}` };
  assert.deepEqual(await remote.inspect(), { head, status: 'open', draft: true });
});

test('a pull request without the published version is changed, also after its merge', async () => {
  const source = (...entries: object[]) => {
    return (remote: Published): void => {
      remote.trees[headSource] = entries;
    };
  };
  const tool = directory('new', added);
  const [one, two, keep] = [file('a.ts', versionOne), file('a.ts', versionTwo), file('keep.ts', hello)];
  const changes: Record<string, (remote: Published) => void> = {
    'another base': (remote) => (remote.into.ref = 'release'),
    'another branch': (remote) => (remote.from.ref = 'feature'),
    'a fork': (remote) => (remote.from.repo = { html_url: 'https://github.com/other/test' }),
    'a deleted fork': (remote) => (remote.from.repo = null),
    'another parent': (remote) => (remote.commit.parents = [other]),
    'a merge of the base': (remote) => (remote.commit.parents = [base, other]),
    'another message': (remote) => (remote.commit.message = 'other'),
    'a file without its change': source(one, keep, tool),
    'another content': source(file('a.ts', hello), keep, tool),
    'another mode': source(file('a.ts', versionTwo, '100755'), keep, tool),
    'a link': source(file('a.ts', versionTwo, '120000'), keep, tool),
    'a file that was not deleted': source(two, file('d.ts', empty), keep, tool),
    'a missing file': source(two, keep),
    'a file in place of a directory': source(two, keep, file('new', hello)),
    'a further change': source(two, file('keep.ts', versionOne), tool),
    'a further deletion': source(two, tool),
    'a further submodule': source(two, keep, tool, { path: 'z', type: 'commit', mode: '160000', sha: other }),
    'a change in another directory': (remote) => {
      remote.trees[docs] = [file('guide.md', versionOne)];
      remote.trees[other] = [file('guide.md', versionTwo)];
      remote.trees[headRoot] = [directory('docs', other), directory('src', headSource)];
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    for (const [pull] of states) {
      const remote = new Published();
      Object.assign(remote.pull, pull);
      change(remote);
      const { draft } = pull;
      assert.deepEqual(
        await remote.inspect(),
        { head, status: 'changed', draft, ...(pull.merged === true && { foreign_merge: true }) },
        name,
      );
      // The commit that was stored earlier does not replace the comparison.
      const stored = await remote.inspect(createRelease({ pr_head: head }));
      assert.deepEqual(
        stored,
        { head, status: 'changed', draft, ...(pull.merged === true && { foreign_merge: true }) },
        name,
      );
    }
  }
});

test('a commit other than the published one is changed, although its content is the same', async () => {
  for (const [pull] of states) {
    const remote = new Published();
    Object.assign(remote.pull, pull);
    remote.from.sha = other;
    const release = createRelease({ pr_head: head });
    assert.deepEqual(await remote.inspect(release), {
      head: other,
      status: 'changed',
      draft: pull.draft,
      ...(pull.merged === true && { foreign_merge: true }),
    });
  }
});

test('an answer that is not clear is no state', async () => {
  const cases: [(remote: Published) => void, GitHubFailure][] = [
    [(remote) => (remote.pull.number = 3), 'unavailable'],
    [(remote) => (remote.pull.html_url = undefined), 'unavailable'],
    // The repository was renamed or transferred.
    [(remote) => (remote.pull.html_url = 'https://github.com/other/test/pull/2'), 'renamed'],
    [(remote) => (remote.pull.merged = undefined), 'unavailable'],
    [(remote) => (remote.pull.merged = true), 'unavailable'],
    [(remote) => (remote.pull.state = 'other'), 'unavailable'],
    [(remote) => (remote.from.sha = ''), 'unavailable'],
    [(remote) => (remote.trees[added] = [{ path: 'tool.sh' }]), 'unavailable'],
    [(remote) => (remote.truncated = true), 'truncated'],
  ];
  for (const [change, code] of cases) {
    const remote = new Published();
    change(remote);
    await assert.rejects(remote.inspect(), failsWith(code), String(change));
  }
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.inspectPullRequest(createRelease(), link), failsWith('unavailable'));
});

test('neither another address nor another version is looked up', async () => {
  const unreachable = createGitHub(() => assert.fail('contacted GitHub'));
  const urls = [
    '',
    'https://github.com/sample/other/pull/2',
    'https://example.com/sample/test/pull/2',
    `https://github.com/${repo}/pull/0`,
    `https://github.com/${repo}/pull/2/files`,
    `https://github.com/${repo}/issues/2`,
  ];
  for (const url of urls) {
    await assert.rejects(unreachable.inspectPullRequest(createRelease(), url), failsWith('target'), url);
  }
  const outdated = createRelease({}, { version: createVersion() });
  await assert.rejects(unreachable.inspectPullRequest(outdated, link), failsWith('target'));
  const unfinished = createRelease({ candidate: undefined });
  await assert.rejects(unreachable.inspectPullRequest(unfinished, link), failsWith('not_ready'));
});

const settled = [{ isDraft: false }, { state: 'CLOSED' }, { state: 'MERGED', isDraft: false }];
/** The draft may exist, but its address was never stored. */
const lost = { state: 'publishing', published_url: undefined } satisfies Partial<Task>;

test('where the merge approves, a lost address is found again whatever people have done', async () => {
  const publisher = (): Promise<string> => assert.fail('published again');
  for (const listed of [{}, ...settled]) {
    for (const overrides of [{}, { publisher }]) {
      const remote = new Published();
      remote.listed = listed;
      const release = createRelease(lost, overrides);
      assert.equal(await createGitHub(remote.gh).publish(release), link);

      remote.commit.message = 'other';
      await assert.rejects(createGitHub(remote.gh).publish(release), (error: unknown) => {
        return failsWith('changed')(error) && error instanceof Error && error.message.includes(link);
      });
    }
  }
});

test('whoever may not publish any more finds the same pull request without a write', async () => {
  const project = createProject({ source: 'github' });
  for (const listed of [{}, ...settled]) {
    const remote = new Published();
    remote.listed = listed;
    const github = createGitHub(remote.gh);
    // The source was fetched by the runtime, but a look needs no publisher.
    const release = createRelease(lost, { project });
    assert.equal(await github.findPullRequest(release), link);

    remote.commit.message = 'other';
    await assert.rejects(github.findPullRequest(release), failsWith('changed'));
  }
  // Nothing else is read or created if there is none.
  const none = createGitHub(async ([command]) => {
    assert.equal(command, 'pr');
    return '[]';
  });
  assert.equal(await none.findPullRequest(createRelease(lost)), undefined);
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.findPullRequest(createRelease(lost)), failsWith('unwritten'));
  const unreachable = createGitHub(() => assert.fail('contacted GitHub'));
  const outdated = createRelease(lost, { version: createVersion() });
  await assert.rejects(unreachable.findPullRequest(outdated), failsWith('target'));
});

test('where a person approves before, only the untouched draft counts as before', async () => {
  for (const listed of settled) {
    const remote = new Published();
    remote.listed = listed;
    const release = createRelease({ ...lost, pr_first: undefined });
    await assert.rejects(createGitHub(remote.gh).publish(release), failsWith('changed'));
  }
});
