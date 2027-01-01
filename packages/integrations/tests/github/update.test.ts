import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Publication, PublicationError } from '@sacty/contracts/backend';
import type { Task } from '@sacty/contracts/task';

import { createGitHub, GitHubError, headBranch } from '../../src/github.js';
import type { Gh, GitHubFailure, PullRequest, Release } from '../../src/github.js';
import { base, base64, createProject, createTask, createVersion, failsWith, repo, taskId } from './support.js';

const previous = 'd'.repeat(40);
const revised = 'e'.repeat(40);
const foreign = 'f'.repeat(40);
const branch = headBranch({ id: taskId, issue: 1 });
const home = `https://github.com/${repo}`;
const link = `${home}/pull/2`;
const message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;

// The names that Git itself gives to these contents.
const versionOne = '83baae61804e65cc73a7201a7252750c76066a30';
const versionTwo = '1f7a7a472abf3dd9643fd615f6da379c4acb3e3a';
const hello = 'ce013625030ba8dba906f756967f9e9ca394464a';

const baseTree = '1'.repeat(40);
const previousTree = '2'.repeat(40);
const revisedTree = '3'.repeat(40);

const file = (path: string, sha: string): object => ({ path, type: 'blob', mode: '100644', sha });

/** The earlier version has also changed b.ts. The revision leaves it as it is in the base. */
const trees: Record<string, object[]> = {
  [baseTree]: [file('a.ts', versionOne), file('b.ts', versionOne)],
  [previousTree]: [file('a.ts', hello), file('b.ts', hello)],
  [revisedTree]: [file('a.ts', versionTwo), file('b.ts', versionOne)],
};

const version = createVersion({ 'a.ts': { data: base64('version 2\n') } });

function createRelease(task: Partial<Task> = {}, overrides: Partial<Release> = {}): Release {
  const continued: Partial<Task> = { pr_first: true, published_url: link, pr_previous: previous };
  return {
    task: createTask(version, { ...continued, ...task }),
    project: createProject({ allowed_paths: undefined }),
    version,
    ...overrides,
  };
}

interface Commit {
  tree: string;
  parents: string[];
  message: string;
}

interface Payload extends Commit {
  variables: { input: { refUpdates: { beforeOid: string; afterOid: string }[] } };
}

/** GitHub with one published draft. It fails every other write, such as a new branch or pull request. */
class Remote {
  tip: string | undefined = previous;
  commits: Record<string, Commit> = {
    [base]: { tree: baseTree, parents: [], message: 'base' },
    [previous]: { tree: previousTree, parents: [base], message },
    [foreign]: { tree: previousTree, parents: [previous], message: 'other' },
  };
  pull: Record<string, unknown> = { number: 2, html_url: link, state: 'open', merged: false, draft: true };
  from: Record<string, unknown> = { ref: branch, repo: { html_url: home } };
  into: Record<string, unknown> = { ref: 'main', repo: { node_id: 'R_synthetic' } };
  /** The commit in the pull request. It follows the branch while it is open. */
  shown = previous;
  /** How many looks still show the earlier commit after the branch has moved. */
  delay = 0;
  writes: string[] = [];
  sent: Record<string, unknown> = {};
  /** Fails a write that then has no effect. */
  beforeWrite: (kind: string) => void = () => undefined;
  afterWrite: (kind: string) => void = () => undefined;

  readonly gh: Gh = async (args, { input } = {}) => {
    const [command, , , path = ''] = args;
    assert.equal(command, 'api', 'looked for another pull request');
    // Every name leads to the destination.
    if (args.includes('--jq')) return `HTTP/2.0 200 OK\r\n\r\n${repo}\n`;
    const route = path.replace(`repos/${repo}/`, '').replace(/^git\//, '');
    if (input === undefined) return JSON.stringify(this.read(route));
    // Only with the headers can a refusal of GitHub be told from a lost answer.
    assert.equal(args.includes('--include'), route === 'graphql');
    return JSON.stringify(this.write(route, JSON.parse(input) as Payload));
  };

  read(route: string): unknown {
    if (route === 'pulls/2') return { ...this.pull, head: { ...this.from, sha: this.look() }, base: this.into };
    if (route === `matching-refs/heads/${encodeURIComponent(branch)}`) {
      return this.tip === undefined ? [] : [{ ref: `refs/heads/${branch}`, object: { sha: this.tip } }];
    }
    const [, kind, sha = ''] = /^(commits|trees)\/([0-9a-f]{40})$/.exec(route) ?? [];
    if (kind === 'trees') return { sha, truncated: false, tree: trees[sha] };
    const commit = this.commits[sha] ?? assert.fail(route);
    return { ...commit, sha, tree: { sha: commit.tree }, parents: commit.parents.map((id) => ({ sha: id })) };
  }

  look(): string {
    const moved = this.pull.state === 'open' && this.tip !== undefined && this.tip !== this.shown;
    if (moved && this.delay-- <= 0) this.shown = this.tip ?? this.shown;
    return this.shown;
  }

  write(kind: string, payload: Payload): unknown {
    this.writes.push(kind);
    this.sent[kind] = payload;
    this.beforeWrite(kind);
    let reply: unknown = {};
    if (kind === 'trees') reply = { sha: revisedTree };
    else if (kind === 'commits') {
      this.commits[revised] = payload;
      reply = { sha: revised };
    } else {
      assert.equal(kind, 'graphql', `created ${kind}`);
      const [{ beforeOid, afterOid }] = payload.variables.input.refUpdates;
      // GitHub compares and moves the branch in one step.
      if (this.tip !== beforeOid) throw new GitHubError('refused');
      this.tip = afterOid;
    }
    this.afterWrite(kind);
    return reply;
  }

  /** What another process does that publishes the same revision. */
  push(): void {
    this.commits[revised] = { tree: revisedTree, parents: [previous], message };
    this.tip = revised;
  }

  publish(release: Release = createRelease(), signal?: AbortSignal): Promise<string> {
    return createGitHub(this.gh).publish(release, signal);
  }

  inspect(task: Partial<Task> = {}): Promise<PullRequest> {
    return createGitHub(this.gh).inspectPullRequest(createRelease({ state: 'published', ...task }), link);
  }
}

const allWrites = ['trees', 'commits', 'graphql'];

/** Also requires that the message leads to the pull request. */
function leavesDraft(code: GitHubFailure): (error: unknown) => boolean {
  return (error) => failsWith(code)(error) && error instanceof Error && error.message.includes(link);
}

type Change = (remote: Remote) => void;

const close: Change = (remote) => {
  Object.assign(remote.pull, { state: 'closed' });
};
const merge: Change = (remote) => {
  Object.assign(remote.pull, { state: 'closed', merged: true });
};
const markReady: Change = (remote) => {
  Object.assign(remote.pull, { draft: false });
};
const remove: Change = (remote) => {
  // GitHub closes the pull request of a deleted branch.
  close(remote);
  remote.tip = undefined;
};

test('a revision becomes the only child of the published commit in the same draft', async () => {
  const remote = new Remote();
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, allWrites);
  // The tree comes from the base, so nothing of the earlier version remains by accident.
  assert.deepEqual(remote.sent.trees, {
    base_tree: baseTree,
    tree: [{ path: 'a.ts', type: 'blob', mode: '100644', content: 'version 2\n' }],
  });
  assert.deepEqual(remote.sent.commits, { message, tree: revisedTree, parents: [previous] });
  const { query, variables } = remote.sent.graphql as { query: string; variables: unknown };
  assert.match(query, /updateRefs\(input:\$input\)/);
  const update = { name: `refs/heads/${branch}`, beforeOid: previous, afterOid: revised, force: false };
  assert.deepEqual(variables, { input: { repositoryId: 'R_synthetic', refUpdates: [update] } });

  // A repetition only compares.
  assert.equal(await remote.publish(), link);
  for (const task of [{}, { pr_head: revised }]) {
    assert.deepEqual(await remote.inspect(task), { head: revised, status: 'open', draft: true });
  }
  assert.deepEqual(remote.writes, allWrites);
});

test('a revision whose answer was lost is confirmed whatever people have done since', async () => {
  const cases: [Change, PullRequest['status']][] = [
    [() => undefined, 'open'],
    [markReady, 'open'],
    [close, 'closed'],
    [merge, 'merged'],
  ];
  for (const [change, status] of cases) {
    const remote = new Remote();
    let offline = false;
    remote.afterWrite = (kind) => {
      offline = kind === 'graphql';
    };
    const gh: Gh = async (args, options) => {
      if (offline) throw new GitHubError('unavailable');
      return remote.gh(args, options);
    };
    await assert.rejects(createGitHub(gh).publish(createRelease()), leavesDraft('unavailable'));

    offline = false;
    // The pull request has followed the branch by now. A merge often removes the branch.
    remote.look();
    change(remote);
    if (status === 'merged') remote.tip = undefined;
    assert.equal(await createGitHub(gh).publish(createRelease()), link);
    assert.deepEqual(await remote.inspect(), { head: revised, status, draft: change !== markReady });
    assert.deepEqual(remote.writes, allWrites);
  }
});

test('a pull request that follows its branch with a delay is neither changed nor written twice', async () => {
  const remote = new Remote();
  remote.delay = 1;
  // Only this answer gets lost.
  remote.afterWrite = (kind) => {
    if (kind === 'graphql') throw new GitHubError('unavailable');
  };
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, allWrites);

  // Another call has written before this one has looked.
  const late = new Remote();
  late.push();
  late.delay = 1;
  assert.equal(await late.publish(), link);
  assert.deepEqual(late.writes, []);

  // This remote ignores the signal, which only ends the waiting here.
  const never = new Remote();
  never.delay = Infinity;
  await assert.rejects(never.publish(createRelease(), AbortSignal.abort()), leavesDraft('unavailable'));
  assert.equal(never.tip, revised);
});

/** What people can do with the draft. None of it may be undone or continued. */
const conflicts: Record<string, Change> = {
  closed: close,
  'merged after another commit': (remote) => {
    remote.tip = foreign;
    remote.look();
    merge(remote);
  },
  'merged into another base': (remote) => {
    remote.into.ref = 'release';
    merge(remote);
  },
  ready: markReady,
  removed: remove,
  'removed just now': (remote) => (remote.tip = undefined),
  pushed: (remote) => (remote.tip = foreign),
  'pushed just now': (remote) => {
    remote.tip = foreign;
    remote.delay = 1;
  },
  'set back': (remote) => (remote.tip = base),
  'with another base': (remote) => (remote.into.ref = 'release'),
  'from another branch': (remote) => (remote.from.ref = 'feature'),
  'from a fork': (remote) => (remote.from.repo = { html_url: 'https://github.com/other/test' }),
  'with the same content after another commit': (remote) => {
    remote.push();
    remote.commits[revised] = { tree: revisedTree, parents: [foreign], message };
  },
  'with other content in the same commit': (remote) => {
    remote.push();
    remote.commits[revised] = { tree: previousTree, parents: [previous], message };
  },
};

test('a draft that people have changed is left alone, by every publisher', async () => {
  const publisher = (): Promise<string> => assert.fail('handed over a changed draft');
  for (const [name, change] of Object.entries(conflicts)) {
    for (const overrides of [{}, { publisher }]) {
      const remote = new Remote();
      change(remote);
      const { tip } = remote;
      await assert.rejects(remote.publish(createRelease({}, overrides)), leavesDraft('changed'), name);
      assert.deepEqual([remote.writes, remote.tip], [[], tip], name);
    }
  }
});

test('whoever may not publish any more only looks for the revision', async () => {
  const find = ({ gh }: Remote): Promise<string | undefined> => {
    return createGitHub(gh).findPullRequest(createRelease());
  };
  const untouched = new Remote();
  assert.equal(await find(untouched), undefined);
  assert.deepEqual([untouched.writes, untouched.tip], [[], previous]);

  const later: Change[] = [() => undefined, markReady, close, merge];
  for (const change of later) {
    const remote = new Remote();
    remote.push();
    remote.look();
    change(remote);
    assert.equal(await find(remote), link);
    assert.deepEqual(remote.writes, []);
  }
  // The branch has moved, and the pull request follows with a delay.
  const late = new Remote();
  late.push();
  late.delay = 1;
  assert.equal(await find(late), link);
  assert.deepEqual(late.writes, []);

  const pushed = new Remote();
  pushed.tip = foreign;
  await assert.rejects(find(pushed), leavesDraft('changed'));
  const settled = new Remote();
  merge(settled);
  await assert.rejects(find(settled), leavesDraft('previous_merged'));
  assert.deepEqual([pushed.writes, settled.writes], [[], []]);
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.findPullRequest(createRelease()), leavesDraft('unwritten'));
});

test('a merge of exactly the version before ends the update for good', async () => {
  const publisher = (): Promise<string> => assert.fail('handed over after the merge');
  const missing = /マージ済み.*含まれず、承認も納品もされていません.*パッチで受け取り.*新しい依頼/;
  for (const overrides of [{}, { publisher }]) {
    // A merge often removes the branch.
    for (const tip of [previous, undefined]) {
      const remote = new Remote();
      merge(remote);
      remote.tip = tip;
      await assert.rejects(remote.publish(createRelease({}, overrides)), (error: unknown) => {
        assert.match(String(error), missing);
        return leavesDraft('previous_merged')(error);
      });
      assert.deepEqual([remote.writes, remote.tip], [[], tip]);
    }
  }

  // The branch still takes the commit, but a merged pull request no longer follows it.
  const late = new Remote();
  late.beforeWrite = (kind) => {
    if (kind === 'graphql') merge(late);
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(late.publish(), leavesDraft('previous_merged'));
    assert.deepEqual([late.writes, late.tip], [allWrites, revised]);
  }

  // This version has the merged content, so the merge is its own.
  const same = new Remote();
  same.commits[previous] = { tree: revisedTree, parents: [foreign], message: 'an earlier title' };
  merge(same);
  assert.equal(await same.publish(), link);
  assert.equal((await same.inspect()).status, 'merged');
  assert.deepEqual(same.writes, []);
});

test('a change right before the write stops it or makes GitHub refuse it', async () => {
  const changes: [Change, GitHubFailure][] = [
    [close, 'changed'],
    [merge, 'previous_merged'],
    [markReady, 'changed'],
  ];
  for (const [change, code] of changes) {
    const remote = new Remote();
    remote.beforeWrite = (kind) => {
      if (kind === 'commits') change(remote);
    };
    await assert.rejects(remote.publish(), leavesDraft(code));
    assert.deepEqual([remote.writes, remote.tip], [['trees', 'commits'], previous]);
  }
  // Moving forward from an earlier commit would be possible, but it would restore the removed one.
  const moves: Change[] = [remove, (remote) => (remote.tip = foreign), (remote) => (remote.tip = base)];
  for (const move of moves) {
    const remote = new Remote();
    let tip: string | undefined;
    remote.beforeWrite = (kind) => {
      if (kind !== 'graphql') return;
      move(remote);
      tip = remote.tip;
    };
    await assert.rejects(remote.publish(), leavesDraft('changed'));
    assert.deepEqual([remote.writes, remote.tip], [allWrites, tip]);
  }
});

test('a failed update tells what it proves and can be repeated', async () => {
  const cases: [kind: string, thrown: GitHubFailure, code: GitHubFailure][] = [
    ['trees', 'unavailable', 'unwritten'],
    ['commits', 'unavailable', 'unwritten'],
    ['graphql', 'refused', 'refused'],
    ['graphql', 'unavailable', 'unavailable'],
  ];
  for (const [kind, thrown, code] of cases) {
    const remote = new Remote();
    remote.beforeWrite = (written) => {
      if (written === kind) throw new GitHubError(thrown);
    };
    await assert.rejects(remote.publish(), (error: unknown) => {
      // The advice for a missing draft would lead to a second one.
      assert.doesNotMatch(String(error), /作成していません|作成を拒否/);
      return leavesDraft(code)(error);
    });
    assert.equal(remote.tip, previous);

    remote.beforeWrite = () => undefined;
    assert.equal(await remote.publish(), link);
    assert.equal(remote.tip, revised);
  }
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.publish(createRelease()), leavesDraft('unwritten'));
});

test('nothing follows a former name, and settings of a project do not enter its draft', async () => {
  const renamed = new Remote();
  renamed.pull.html_url = 'https://github.com/other/test/pull/2';
  await assert.rejects(renamed.publish(), leavesDraft('renamed'));
  assert.deepEqual(renamed.writes, []);

  const remote = new Remote();
  const release = createRelease({}, { reserved: ['former/test'] });
  await assert.rejects(remote.publish(release), leavesDraft('settings'));
  assert.deepEqual(remote.writes, []);
  // What is already there is only confirmed.
  remote.push();
  assert.equal(await remote.publish(release), link);
});

test('a revision that brings back the published content needs no commit', async () => {
  const publisher = (): Promise<string> => assert.fail('published again');
  for (const overrides of [{}, { publisher }]) {
    const remote = new Remote();
    remote.commits[previous] = { tree: revisedTree, parents: [foreign], message: 'an earlier title' };
    assert.equal(await remote.publish(createRelease({}, overrides)), link);
    assert.deepEqual(remote.writes, []);
    for (const task of [{}, { pr_head: previous }]) {
      assert.deepEqual(await remote.inspect(task), { head: previous, status: 'open', draft: true });
    }
  }
});

test('a publisher elsewhere continues the same draft, and GitHub shows the outcome', async () => {
  const project = createProject({ allowed_paths: undefined, source: 'github' });
  const cases: [effect: Change, error: Error | undefined, code: GitHubFailure | undefined][] = [
    [(remote) => remote.push(), undefined, undefined],
    // It has written before the connection was lost.
    [(remote) => remote.push(), new Error('synthetic'), undefined],
    [() => undefined, undefined, 'unavailable'],
    [() => undefined, new Error('synthetic'), 'unavailable'],
    [() => undefined, new PublicationError('refused'), 'refused'],
    [() => undefined, new PublicationError('unwritten'), 'unwritten'],
    [(remote) => (remote.tip = foreign), new PublicationError('collision'), 'changed'],
    [remove, new PublicationError('refused'), 'changed'],
  ];
  for (const [effect, error, code] of cases) {
    const remote = new Remote();
    const received: Publication[] = [];
    const publisher = async (publication: Publication): Promise<string> => {
      received.push(publication);
      effect(remote);
      if (error !== undefined) throw error;
      return revised;
    };
    const sending = remote.publish(createRelease({}, { project, publisher }));
    if (code === undefined) assert.equal(await sending, link);
    else await assert.rejects(sending, leavesDraft(code), String(error));
    // This process never writes in its place.
    assert.deepEqual(remote.writes, []);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0]?.previous, { head: previous, number: 2 });
    assert.deepEqual([received[0]?.base, received[0]?.patch], [base, version.patch]);
  }
  await assert.rejects(new Remote().publish(createRelease({}, { project })), failsWith('publisher'));
});

test('an inspection compares a revision with the commit before it and with the base', async () => {
  const cases: [Change, PullRequest['status']][] = [
    [() => undefined, 'open'],
    [close, 'closed'],
    [merge, 'merged'],
  ];
  for (const [change, status] of cases) {
    const published = new Remote();
    published.push();
    published.look();
    change(published);
    const seen = await published.inspect({ pr_head: revised });
    assert.deepEqual(seen, { head: revised, status, draft: true });
    // The first version has the base as its parent. A revision never has.
    const unrelated = await published.inspect({ pr_previous: undefined });
    // A merge is still observable for an unrelated version, without ever treating it as ours.
    const evidence = status === 'merged' ? { foreign_merge: true } : {};
    assert.deepEqual(unrelated, { head: revised, status: 'changed', draft: true, ...evidence });

    // Somebody has set the branch back to the earlier version, which is not this one.
    const former = new Remote();
    change(former);
    for (const task of [{}, { pr_head: revised }]) {
      assert.deepEqual(await former.inspect(task), {
        head: previous,
        status: 'changed',
        draft: true,
        ...evidence,
      });
    }
  }
});

test('without a complete record of the draft, nothing reaches GitHub', async () => {
  const unreachable = createGitHub(() => assert.fail('contacted GitHub'));
  const records: Partial<Task>[] = [
    { pr_previous: undefined },
    { pr_previous: 'main' },
    { published_url: undefined },
    { published_url: 'https://github.com/sample/other/pull/2' },
    { published_url: `${link}/files` },
  ];
  for (const record of records) {
    await assert.rejects(
      unreachable.publish(createRelease(record)),
      failsWith('target'),
      JSON.stringify(record),
    );
  }
});

function authorRepair(patch = version.patch) {
  const fileVersion = { ...version, patch };
  const task = createTask(fileVersion, { state: 'ready' });
  assert.ok(task.candidate && task.created_by);
  const repair = {
    review: '9'.repeat(32),
    round: 1,
    selected: ['fact'],
    github: repo,
    number: 2,
    url: link,
    ref: 'work',
    branch: 'main',
    open: true,
    writable: true,
    fork: false,
    head: base,
    base: previous,
    confirmed: { at: 1, by: task.created_by, digest: task.candidate.digest, head: base },
  };
  task.repair_pull = repair;
  return {
    repair,
    release: { task, version: fileVersion, project: createProject({ allowed_paths: undefined }) },
  };
}
test('repair lookup requires a direct child with the confirmed tree, including after a later author commit', async () => {
  const { findRepair } = await import('../../src/github/repair.js');
  const { repair, release } = authorRepair();
  const remote = new Remote();
  remote.commits[revised] = { tree: revisedTree, parents: [base], message };
  remote.commits[foreign] = { tree: revisedTree, parents: [revised], message: 'author follow-up' };
  let status = 'ahead';
  const gh: Gh = async (args, opts) => {
    if (args[3]?.includes('/compare/'))
      return JSON.stringify({
        status,
        merge_base_commit: { sha: base },
        commits: [{ sha: revised, parents: [{ sha: base }] }],
      });
    return remote.gh(args, opts);
  };
  const read = async () => ({ ...repair, head: foreign });
  assert.equal(await findRepair(gh, release, read), revised);
  remote.commits[revised].tree = previousTree;
  await assert.rejects(findRepair(gh, release, read), failsWith('changed'));
  status = 'diverged';
  await assert.rejects(findRepair(gh, release, read), failsWith('unavailable'));
  assert.deepEqual(remote.writes, []);
});

test('local append rejects a removed executable bit without writing', async () => {
  const { appendRepair } = await import('../../src/github/repair.js');
  const { repair, release } = authorRepair('diff --git a/a.ts b/a.ts\nold mode 100755\nnew mode 100644\n');
  const remote = new Remote();
  await assert.rejects(
    appendRepair(remote.gh, release, async () => repair),
    (error: unknown) => error instanceof PublicationError && error.code === 'unwritten',
  );
  assert.deepEqual(remote.writes, []);
});
