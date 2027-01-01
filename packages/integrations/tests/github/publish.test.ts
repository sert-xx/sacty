import assert from 'node:assert/strict';
import { test } from 'node:test';

import { publicationFailure, type PublicationFailure } from '@sacty/application/ports';
import { type Publication, PublicationError, type PublicationRejection } from '@sacty/contracts/backend';
import type { DecisionRecord } from '@sacty/contracts/policy';

import { createGitHub, GitHubError, headBranch } from '../../src/github.js';
import type { Gh, GitHubFailure, Release } from '../../src/github.js';
import { base, createProject, createTask, createVersion, failsWith, repo, taskId } from './support.js';

const baseTree = 'b'.repeat(40);
const newTree = 'c'.repeat(40);
const head = 'd'.repeat(40);
const other = 'e'.repeat(40);
const branch = headBranch({ id: taskId, issue: 1 });

function createRelease(overrides: Partial<Release> = {}): Release {
  const version = createVersion();
  return { task: createTask(version), project: createProject(), version, ...overrides };
}

/** The few objects that a publication touches. A test changes them to cause a conflict. */
class Remote {
  main = base;
  /** The branch of the task. */
  tip: string | undefined;
  message: unknown;
  tree = newTree;
  parents = [base];
  pulls: Record<string, unknown>[] = [];
  /** Every write, in order. */
  writes: string[] = [];
  sent: Record<string, unknown> = {};
  body = '';
  /** Fields of the draft that differ from the expected ones. */
  draft: Record<string, unknown> = {};
  afterWrite: (kind: string) => void = () => undefined;
  /** Fails a write that then has no effect. */
  beforeWrite: (kind: string) => void = () => undefined;
  /** Where GitHub leads a name now. This login finds nothing under any other name. */
  names: Record<string, string | undefined> = { [repo]: repo };
  /** Every name whose present form was asked for. */
  asked: string[] = [];

  readonly gh: Gh = async (args, { input } = {}) => {
    const [command, action] = args;
    if (command === 'pr' && action === 'list') return this.list(args);
    const path = args[3] ?? '';
    const prefix = `repos/${repo}/git/`;
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
    if (path === `repos/${repo}/pulls`) return this.create(args, input ?? '');
    if (args.includes('--jq')) return this.presentName(path.slice('repos/'.length));
    assert.ok(path.startsWith(prefix), path);
    // Only with the headers can a refusal of GitHub be told from a lost answer.
    assert.equal(args.includes('--include'), path === `${prefix}refs`);
    const route = path.slice(prefix.length);
    return JSON.stringify(input === undefined ? this.read(route) : this.write(route, input));
  };

  presentName(name: string): string {
    this.asked.push(name);
    const found = this.names[name];
    if (found === undefined) throw new GitHubError('refused', undefined, 404);
    return `HTTP/2.0 200 OK\nX-Synthetic: value\r\n\r\n${found}\n`;
  }

  read(route: string): unknown {
    const ref = (name: string, sha: string) => [{ ref: `refs/heads/${name}`, object: { sha } }];
    switch (route) {
      case 'matching-refs/heads/main':
        return ref('main', this.main);
      case `matching-refs/heads/${encodeURIComponent(branch)}`:
        return this.tip === undefined ? [] : ref(branch, this.tip);
      case `commits/${base}`:
        return { sha: base, tree: { sha: baseTree }, parents: [], message: 'base' };
      case `commits/${head}`:
        return {
          sha: head,
          tree: { sha: this.tree },
          parents: this.parents.map((sha) => ({ sha })),
          message: this.message,
        };
      default:
        return assert.fail(route);
    }
  }

  write(kind: string, input: string): unknown {
    const payload = JSON.parse(input) as Record<string, unknown>;
    this.writes.push(kind);
    this.beforeWrite(kind);
    this.sent[kind] = payload;
    if (kind === 'commits') this.message = payload.message;
    if (kind === 'refs') this.tip = head;
    this.afterWrite(kind);
    const created: Record<string, string> = { blobs: other, trees: newTree, commits: head };
    return { sha: created[kind] };
  }

  list(args: readonly string[]): string {
    for (const value of ['--repo', repo, '--head', branch, '--state', 'all']) assert.ok(args.includes(value));
    return JSON.stringify(this.pulls);
  }

  create(args: readonly string[], input: string): string {
    for (const value of ['--include', 'POST', '--input']) assert.ok(args.includes(value), value);
    const { body, ...target } = JSON.parse(input) as Record<string, unknown>;
    assert.deepEqual(target, { title: 'fix: 在庫の修正', head: branch, base: 'main', draft: true });
    this.writes.push('pull');
    this.beforeWrite('pull');
    this.body = String(body);
    this.addDraft();
    this.afterWrite('pull');
    return '';
  }

  addDraft(): void {
    this.pulls.push({
      number: 2,
      url: `https://github.com/${repo}/pull/2`,
      headRefName: branch,
      headRefOid: this.tip ?? head,
      baseRefName: 'main',
      isCrossRepository: false,
      isDraft: true,
      state: 'OPEN',
      ...this.draft,
    });
  }

  publish(release: Release = createRelease()): Promise<string> {
    return createGitHub(this.gh).publish(release);
  }
}

const link = `https://github.com/${repo}/pull/2`;
const allWrites = ['trees', 'commits', 'refs', 'pull'];

test('a change becomes one draft, also when it is published again', async () => {
  const remote = new Remote();
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, allWrites);
  assert.deepEqual(remote.sent.trees, {
    base_tree: baseTree,
    tree: [
      { path: 'src/a.ts', type: 'blob', mode: '100644', content: 'changed' },
      { path: 'src/d.ts', type: 'blob', mode: '100644', sha: null },
    ],
  });
  assert.deepEqual(remote.sent.commits, {
    message: `fix: 在庫の修正\n\nSacty-Task: ${taskId}`,
    tree: newTree,
    parents: [base],
  });
  assert.deepEqual(remote.sent.refs, { ref: `refs/heads/${branch}`, sha: head });
  assert.match(remote.body, /## 受け入れ条件\n\n- 欠品なら 0 個\n/);

  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, [...allWrites, 'trees']);
});

test('where the merge approves, the draft is created in the same way and says so', async () => {
  const remote = new Remote();
  const version = createVersion();
  const task = createTask(version, { pr_first: true });
  assert.equal(await remote.publish(createRelease({ version, task })), link);
  assert.deepEqual(remote.writes, allWrites);
  assert.match(remote.body, /人が差分を承認する前に作成しました/);
});

test('a lost response does not repeat a write', async () => {
  const remote = new Remote();
  remote.afterWrite = (kind) => {
    if (kind === 'refs' || kind === 'pull') throw new Error('synthetic');
  };
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, allWrites);
});

test('a draft whose answer was lost is found after the base has moved on', async () => {
  const remote = new Remote();
  let offline = false;
  remote.afterWrite = (kind) => {
    offline = kind === 'pull';
  };
  const gh: Gh = async (args, options) => {
    if (offline) throw new GitHubError('unavailable');
    return remote.gh(args, options);
  };
  await assert.rejects(createGitHub(gh).publish(createRelease()), failsWith('unavailable'));
  assert.equal(remote.pulls.length, 1);

  offline = false;
  remote.main = other;
  assert.equal(await createGitHub(gh).publish(createRelease()), link);
  assert.deepEqual(remote.writes, [...allWrites, 'trees']);
});

test('a base that moves while the draft is created does not hide the draft', async () => {
  const remote = new Remote();
  remote.beforeWrite = (kind) => {
    if (kind === 'pull') remote.main = other;
  };
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, allWrites);
});

test('a publisher confirms an earlier draft after the base has moved on', async () => {
  const remote = new Remote();
  remote.addDraft();
  remote.main = other;
  assert.equal(await remote.publish(createRelease({ publisher: async () => head })), link);

  // It could still fail before it has compared the content.
  remote.message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;
  const failing = createRelease({ publisher: () => Promise.reject(new Error('synthetic')) });
  await assert.rejects(remote.publish(failing), failsWith('unavailable'));

  // Without a draft there is nothing to confirm, and nothing may be created.
  remote.pulls = [];
  const publisher = (): Promise<string> => assert.fail('handed over with a moved base');
  await assert.rejects(remote.publish(createRelease({ publisher })), failsWith('base_moved'));
  assert.deepEqual(remote.writes, []);
});

test('a changed draft is neither a success nor missing', async () => {
  const changes: ((remote: Remote) => void)[] = [
    (remote) => (remote.tree = baseTree),
    (remote) => (remote.parents = [other]),
    (remote) => (remote.message = 'other'),
    (remote) => (remote.draft = { state: 'MERGED' }),
    (remote) => (remote.draft = { state: 'CLOSED' }),
    (remote) => (remote.draft = { isDraft: false }),
    (remote) => (remote.draft = { baseRefName: 'release' }),
  ];
  for (const [index, change] of changes.entries()) {
    for (const main of [base, other]) {
      const remote = new Remote();
      remote.message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;
      change(remote);
      // The branch of the task is gone. It must not appear again.
      remote.addDraft();
      remote.main = main;
      await assert.rejects(remote.publish(), (error: unknown) => {
        assert.ok(failsWith('changed')(error), `${index} ${String(error)}`);
        assert.ok(error instanceof Error && error.message.includes(link));
        return true;
      });
      assert.ok(!remote.writes.includes('refs') && !remote.writes.includes('pull'));
    }
  }
});

function failAt(kind: string, code: GitHubFailure): (written: string) => void {
  return (written) => {
    if (written === kind) throw new GitHubError(code);
  };
}

test('a failure before the first visible write proves that nothing was published', async () => {
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.publish(createRelease()), failsWith('unwritten'));
  const publisher = (): Promise<string> => assert.fail('handed over without a confirmed base');
  await assert.rejects(offline.publish(createRelease({ publisher })), failsWith('unwritten'));

  // A login that can only read fails at the first object.
  for (const kind of ['trees', 'commits']) {
    const remote = new Remote();
    remote.beforeWrite = failAt(kind, 'unavailable');
    await assert.rejects(remote.publish(), failsWith('unwritten'), kind);
    assert.equal(remote.tip, undefined);
    assert.ok(!remote.writes.includes('refs') && !remote.writes.includes('pull'));
  }
});

test('only an answer of GitHub makes the failure of a visible write definite', async () => {
  for (const kind of ['refs', 'pull']) {
    for (const code of ['refused', 'unavailable'] as const) {
      const remote = new Remote();
      remote.beforeWrite = failAt(kind, code);
      await assert.rejects(remote.publish(), failsWith(code), `${kind} ${code}`);
      assert.deepEqual(remote.pulls, []);

      // Once the cause is gone, the same call continues with what is there.
      remote.beforeWrite = () => undefined;
      assert.equal(await remote.publish(), link);
      assert.equal(remote.pulls.length, 1);
    }
  }
});

test('a refused write still acknowledges the draft that is already there', async () => {
  const remote = new Remote();
  remote.beforeWrite = (kind) => {
    if (kind !== 'pull') return;
    remote.addDraft();
    throw new GitHubError('refused');
  };
  assert.equal(await remote.publish(), link);
  assert.equal(remote.pulls.length, 1);
});

test('a failed read after a visible write leaves the outcome open', async () => {
  const remote = new Remote();
  const gh: Gh = async (args, options) => {
    if (remote.tip !== undefined) throw new GitHubError('unavailable');
    return remote.gh(args, options);
  };
  await assert.rejects(createGitHub(gh).publish(createRelease()), failsWith('unavailable'));
  assert.deepEqual(remote.writes, ['trees', 'commits', 'refs']);
});

test('the application learns from the code what a failure proves', () => {
  const expected: Record<GitHubFailure, PublicationFailure> = {
    unavailable: 'unknown',
    truncated: 'unknown',
    issue: 'unknown',
    unrecorded: 'unknown',
    not_ready: 'blocked',
    target: 'blocked',
    publisher: 'blocked',
    collision: 'blocked',
    changed: 'blocked',
    previous_merged: 'overtaken',
    base_moved: 'refused',
    settings: 'refused',
    renamed: 'refused',
    refused: 'refused',
    unwritten: 'unwritten',
  };
  for (const [code, failure] of Object.entries(expected)) {
    assert.equal(publicationFailure(new GitHubError(code as GitHubFailure)), failure, code);
  }
});

test('nothing follows a former name of the destination to another repository', async () => {
  const remote = new Remote();
  remote.names = { [repo]: 'other/test' };
  await assert.rejects(remote.publish(), failsWith('renamed'));
  assert.deepEqual(remote.writes, []);

  // GitHub ignores the letter case.
  const same = new Remote();
  same.names = { [repo]: repo.toUpperCase() };
  assert.equal(await same.publish(), link);
  assert.deepEqual(same.asked, [repo]);
  // The draft exists now, so nothing is created and nothing has to be asked.
  assert.equal(await same.publish(), link);
  assert.deepEqual(same.asked, [repo]);
});

/** Creates the draft, unless the test must not get that far. */
function publisherOf(remote: Remote): () => Promise<string> {
  return async () => {
    remote.addDraft();
    return head;
  };
}

test('settings of a registered project do not become a draft under any name', async () => {
  const cases: [reserved: string[], asked: string[]][] = [
    [['other/test', 'Sample/Test'], []],
    [
      ['gone/test', 'former/test'],
      ['gone/test', 'former/test'],
    ],
  ];
  for (const [reserved, asked] of cases) {
    for (const elsewhere of [false, true]) {
      const remote = new Remote();
      remote.names = { [repo]: repo, 'former/test': 'Sample/test' };
      const publisher = elsewhere ? publisherOf(remote) : undefined;
      await assert.rejects(remote.publish(createRelease({ reserved, publisher })), failsWith('settings'));
      assert.deepEqual([remote.asked, remote.writes, remote.pulls], [asked, [], []]);
    }
  }
});

test('the same files are published where no project is registered', async () => {
  const reserved = ['gone/test', 'former/test'];
  for (const elsewhere of [false, true]) {
    const remote = new Remote();
    // The former name now belongs to another repository.
    remote.names = { [repo]: repo, 'former/test': 'former/test' };
    const publisher = elsewhere ? publisherOf(remote) : undefined;
    assert.equal(await remote.publish(createRelease({ reserved, publisher })), link);
    assert.deepEqual(remote.asked, elsewhere ? reserved : [...reserved, repo]);
  }
});

test('without an answer about a reserved name, nothing is created', async () => {
  for (const status of [undefined, 401, 403, 429]) {
    for (const elsewhere of [false, true]) {
      const remote = new Remote();
      const gh: Gh = async (args, options) => {
        if (!args.includes('--jq')) return remote.gh(args, options);
        throw new GitHubError(status === undefined ? 'unavailable' : 'refused', undefined, status);
      };
      const publisher = elsewhere ? publisherOf(remote) : undefined;
      const release = createRelease({ reserved: ['former/test'], publisher });
      await assert.rejects(createGitHub(gh).publish(release), failsWith('unwritten'), String(status));
      assert.deepEqual([remote.writes, remote.pulls], [[], []]);
    }
  }
});

test('a draft from before the registration is confirmed all the same', async () => {
  const remote = new Remote();
  await remote.publish();
  remote.names = {};
  const reserved = [repo];
  assert.equal(await remote.publish(createRelease({ reserved })), link);
  assert.equal(await remote.publish(createRelease({ reserved, publisher: async () => head })), link);
  assert.equal(remote.pulls.length, 1);
  assert.deepEqual(remote.asked, [repo]);
});

test('an interrupted publication continues from its branch', async () => {
  const remote = new Remote();
  remote.tip = head;
  remote.message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;
  assert.equal(await remote.publish(), link);
  assert.deepEqual(remote.writes, ['trees', 'pull']);
});

test('a branch with other content is never overwritten', async () => {
  const conflicts: ((remote: Remote) => void)[] = [
    (remote) => (remote.tree = baseTree),
    (remote) => (remote.parents = [other]),
    (remote) => (remote.parents = [base, other]),
    (remote) => (remote.message = 'other'),
  ];
  for (const change of conflicts) {
    const remote = new Remote();
    remote.tip = head;
    remote.message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;
    change(remote);
    await assert.rejects(remote.publish(), failsWith('collision'));
    assert.deepEqual(remote.writes, ['trees']);
  }
});

test('only an open draft of the same commit is acknowledged', async () => {
  const cases: [Record<string, unknown>, GitHubFailure][] = [
    [{ headRefOid: other }, 'changed'],
    [{ headRefOid: '' }, 'unavailable'],
    [{ url: `${link}/extra` }, 'collision'],
    [{ baseRefName: 'release' }, 'changed'],
    [{ state: 'CLOSED' }, 'changed'],
    [{ isDraft: false }, 'changed'],
    [{ isCrossRepository: true }, 'unavailable'],
  ];
  for (const [draft, code] of cases) {
    const remote = new Remote();
    remote.draft = draft;
    await assert.rejects(remote.publish(), failsWith(code), JSON.stringify(draft));
    assert.equal(remote.writes.filter((kind) => kind === 'pull').length, 1);
  }
  const ambiguous = new Remote();
  ambiguous.addDraft();
  ambiguous.addDraft();
  await assert.rejects(ambiguous.publish(), failsWith('changed'));
  assert.ok(!ambiguous.writes.includes('pull'));
});

test('a moved base stops the publication before the next write', async () => {
  const moved = new Remote();
  moved.main = other;
  await assert.rejects(moved.publish(), failsWith('base_moved'));
  assert.deepEqual(moved.writes, []);

  for (const [kind, writes] of [
    ['commits', ['trees', 'commits']],
    ['refs', ['trees', 'commits', 'refs']],
  ] as const) {
    const remote = new Remote();
    remote.afterWrite = (written) => {
      if (written === kind) remote.main = other;
    };
    await assert.rejects(remote.publish(), failsWith('base_moved'));
    assert.deepEqual(remote.writes, writes);
  }
});

test('bytes that are not text are uploaded unchanged', async () => {
  const data = Buffer.from([0xff, 0x00, 0x80]).toString('base64');
  const version = createVersion({ 'src/icon.bin': { data, executable: true } });
  const remote = new Remote();
  await remote.publish(createRelease({ version, task: createTask(version) }));
  assert.deepEqual(remote.sent.blobs, { content: data, encoding: 'base64' });
  assert.deepEqual(remote.sent.trees, {
    base_tree: baseTree,
    tree: [{ path: 'src/icon.bin', type: 'blob', mode: '100755', sha: other }],
  });
});

const unreachable = createGitHub(() => assert.fail('contacted GitHub'));

test('a change outside its approval never reaches GitHub', async () => {
  const version = createVersion();
  const task = createTask(version);
  const workflow = createVersion({ '.github/workflows/ci.yml': null });
  const cases: Partial<Release>[] = [
    { version: { ...version, patch: 'other' } },
    { version: workflow, task: createTask(workflow), project: createProject({ allowed_paths: undefined }) },
    { project: createProject({ github: 'sample/other' }) },
    { project: createProject({ branch: 'release' }) },
    { project: createProject({ allowed_paths: ['docs'] }) },
    { project: createProject({ source_paths: ['docs'] }) },
    { task: { ...task, input: { ...task.input, allowed_paths: ['src/a.ts'] } } },
    { task: { ...task, id: '../main' } },
    { task: { ...task, base: 'main' } },
  ];
  for (const change of cases) {
    await assert.rejects(
      unreachable.publish(createRelease(change)),
      failsWith('target'),
      JSON.stringify(change),
    );
  }
});

test('an unfinished decision never reaches GitHub', async () => {
  const version = createVersion();
  const task = createTask(version, { agent_names: { decide: 'lead' } });
  const digest = task.candidate?.digest ?? '';
  const record: DecisionRecord = {
    id: other,
    candidate_id: '',
    digest,
    inputs: '',
    reports: {},
    judgment: { verdict: 'pass', action: '条件どおり', responses: [] },
  };
  const rejected = { ...record, judgment: { ...record.judgment, verdict: 'unsure' as const } };
  const outdated = { ...record, digest: 'other' };
  for (const change of [
    { task },
    { task, ruling: { record: rejected, withdrawals: 0 } },
    { task, ruling: { record: outdated, withdrawals: 0 } },
    { task: createTask(version, { state: 'approved' }) },
    { task: createTask(version, { candidate: undefined }) },
  ]) {
    await assert.rejects(unreachable.publish(createRelease(change)), failsWith('not_ready'));
  }
  const remote = new Remote();
  assert.equal(await remote.publish(createRelease({ task, ruling: { record, withdrawals: 0 } })), link);
});

test('a source fetched by the runtime is only published there', async () => {
  const version = createVersion();
  const remoteSource = { project: createProject({ source: 'github' }), author: 'codex' as const };
  await assert.rejects(unreachable.publish(createRelease(remoteSource)), failsWith('publisher'));
  const task = createTask(version, { remote_source: true });
  await assert.rejects(unreachable.publish(createRelease({ task })), failsWith('publisher'));

  const remote = new Remote();
  const received: Publication[] = [];
  const publisher = async (publication: Publication): Promise<string> => {
    received.push(publication);
    remote.addDraft();
    return head;
  };
  assert.equal(await remote.publish(createRelease({ ...remoteSource, publisher })), link);
  assert.deepEqual(remote.writes, []);
  assert.equal(received.length, 1);
  const [{ body, ...publication }] = received as [Publication];
  assert.match(body, /## 変更内容/);
  assert.deepEqual(publication, {
    id: taskId,
    github: repo,
    branch: 'main',
    base,
    issue: 1,
    title: 'fix: 在庫の修正',
    message: `fix: 在庫の修正\n\nSacty-Task: ${taskId}\nCo-authored-by: Codex <codex@openai.com>`,
    patch: 'synthetic',
  });
});

test('a publisher that a person chose replaces the writes of this process', async () => {
  const remote = new Remote();
  const release = createRelease();
  const publisher = async ({ patch }: Publication): Promise<string> => {
    assert.equal(patch, release.version.patch);
    remote.addDraft();
    return head;
  };
  assert.equal(await remote.publish({ ...release, publisher }), link);
  assert.deepEqual(remote.writes, []);

  // A failure must not lead back to the other way.
  const failed = new Remote();
  const failing = { ...release, publisher: () => Promise.reject(new Error('synthetic')) };
  await assert.rejects(failed.publish(failing), failsWith('unavailable'));
  assert.deepEqual(failed.writes, []);
});

test('a login is confirmed without reading its token', async () => {
  const calls: (readonly string[])[] = [];
  const accepted = createGitHub(async (args) => {
    calls.push(args);
    return '{"resources":{}}';
  });
  await accepted.confirmLogin();
  assert.deepEqual(calls, [['api', '--hostname', 'github.com', 'rate_limit']]);
  const revoked = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(revoked.confirmLogin(), failsWith('unavailable'));
});

test('other work on the branch is recognized although the publisher fails without a reason', async () => {
  const publisher = (): Promise<string> => Promise.reject(new Error('synthetic'));
  // Git ends the message with a line break. That is not a difference.
  const message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}\n`;
  const cases: [(remote: Remote) => void, GitHubFailure][] = [
    [() => undefined, 'unavailable'],
    [
      (remote) => {
        remote.addDraft();
      },
      'unavailable',
    ],
    [(remote) => (remote.parents = [other]), 'collision'],
    [(remote) => (remote.message = 'other'), 'collision'],
    [
      (remote) => {
        remote.message = 'other';
        remote.addDraft();
      },
      'changed',
    ],
  ];
  for (const [change, code] of cases) {
    const remote = new Remote();
    remote.tip = head;
    remote.message = message;
    change(remote);
    await assert.rejects(remote.publish(createRelease({ publisher })), failsWith(code));
    assert.deepEqual(remote.writes, []);
  }
});

test('what a publisher proves counts together with what is on GitHub', async () => {
  const pushed = (remote: Remote): void => {
    remote.tip = head;
    remote.message = `fix: 在庫の修正\n\nSacty-Task: ${taskId}`;
  };
  const drafted = (remote: Remote): void => {
    pushed(remote);
    remote.addDraft();
  };
  const closed = (remote: Remote): void => {
    remote.draft = { state: 'CLOSED' };
    drafted(remote);
  };
  const cases: [PublicationRejection, (remote: Remote) => void, GitHubFailure][] = [
    ['unwritten', () => undefined, 'unwritten'],
    ['refused', () => undefined, 'refused'],
    ['refused', pushed, 'refused'],
    // Only the publisher has compared the content. The parent and the message are the approved ones.
    ['collision', pushed, 'collision'],
    ['collision', drafted, 'changed'],
    ['collision', closed, 'changed'],
    // An earlier call has left a draft that nobody has compared yet.
    ['unwritten', drafted, 'unavailable'],
    ['refused', drafted, 'unavailable'],
  ];
  for (const [rejection, change, code] of cases) {
    const remote = new Remote();
    const publisher = async (): Promise<never> => {
      change(remote);
      throw new PublicationError(rejection);
    };
    await assert.rejects(remote.publish(createRelease({ publisher })), (error: unknown) => {
      assert.ok(failsWith(code)(error), `${rejection} ${String(error)}`);
      assert.ok(error instanceof Error);
      return error.message.includes(link) === (code === 'changed');
    });
    assert.deepEqual(remote.writes, []);
  }

  // If GitHub cannot be read afterwards, the statement of the publisher is not enough.
  const remote = new Remote();
  let offline = false;
  const gh: Gh = async (args, options) => {
    if (offline) throw new GitHubError('unavailable');
    return remote.gh(args, options);
  };
  const publisher = async (): Promise<never> => {
    offline = true;
    throw new PublicationError('refused');
  };
  await assert.rejects(createGitHub(gh).publish(createRelease({ publisher })), failsWith('unavailable'));
});

test('the report of a publisher is confirmed on GitHub', async () => {
  const project = createProject({ source: 'github' });
  const missing = new Remote();
  await assert.rejects(
    missing.publish(createRelease({ project, publisher: async () => head })),
    failsWith('unavailable'),
  );
  const different = new Remote();
  different.addDraft();
  await assert.rejects(
    different.publish(createRelease({ project, publisher: async () => other })),
    failsWith('changed'),
  );
  const failed = new Remote();
  await assert.rejects(
    failed.publish(createRelease({ project, publisher: () => Promise.reject(new Error('synthetic')) })),
    failsWith('unavailable'),
  );
  for (const remote of [missing, different, failed]) assert.deepEqual(remote.writes, []);
});
