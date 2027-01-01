import assert from 'node:assert/strict';
import { test } from 'node:test';

import { maxPullCommentLength } from '@sacty/contracts/job';
import type { PullFeed, Task } from '@sacty/contracts/task';

import { createGitHub, GitHubError, headBranch } from '../../src/github.js';
import type { Gh, GitHubFailure } from '../../src/github.js';
import { createTask, createVersion, failsWith, repo, taskId } from './support.js';

const head = 'd'.repeat(40);
const other = 'e'.repeat(40);
const link = `https://github.com/${repo}/pull/2`;
const early = '2030-01-01T00:00:00Z';
const late = '2030-01-02T00:00:00Z';

const reader = { __typename: 'User', login: 'reader', databaseId: 11 };
const writer = { __typename: 'User', login: 'writer', databaseId: 12 };

function createPublished(overrides: Partial<Task> = {}): Task {
  const published: Partial<Task> = { state: 'published', pr_first: true, published_url: link, pr_head: head };
  return createTask(createVersion(), { ...published, ...overrides });
}

function post(id: string, overrides: object = {}): Record<string, unknown> {
  return {
    id,
    author: writer,
    body: `text of ${id}`,
    url: `${link}#${id}`,
    createdAt: early,
    publishedAt: early,
    lastEditedAt: null,
    isMinimized: false,
    ...overrides,
  };
}

function review(id: string, state: string, overrides: object = {}): Record<string, unknown> {
  return post(id, { state, commit: { oid: head }, ...overrides });
}

function thread(comments: object[], overrides: object = {}): Record<string, unknown> {
  return {
    isResolved: false,
    isOutdated: false,
    path: 'src/a.ts',
    line: 7,
    diffSide: 'RIGHT',
    comments: list(comments),
    ...overrides,
  };
}

/** A comment on a line. It only answers another one with `replyTo`. */
function reply(id: string, overrides: object = {}): Record<string, unknown> {
  const details = { originalCommit: { oid: head }, replyTo: null, pullRequestReview: holder() };
  return post(id, { state: 'SUBMITTED', ...details, ...overrides });
}

/** The review that GitHub keeps for every comment on a line. */
function holder(overrides: object = {}): object {
  return { state: 'COMMENTED', isMinimized: false, commit: { oid: head }, ...overrides };
}

function list(nodes: unknown[], hasPreviousPage = false): object {
  return { nodes, pageInfo: { hasPreviousPage } };
}

function checksOf(rollup: unknown, oid = head): object {
  return { nodes: [{ commit: { oid, statusCheckRollup: rollup } }] };
}

/** GitHub with one pull request. It answers nothing but the feed and the permission of a person. */
class Remote {
  pull: Record<string, unknown> = {
    number: 2,
    url: link,
    state: 'OPEN',
    isDraft: true,
    headRefName: headBranch({ id: taskId, issue: 1 }),
    headRefOid: head,
    baseRefName: 'main',
    headRepository: { url: `https://github.com/${repo}` },
    commits: checksOf({ state: 'SUCCESS' }),
    comments: list([]),
    reviews: list([]),
    reviewThreads: list([]),
  };
  /** Added to the reply next to the data. */
  extra: object = {};
  /** Whether the login may read the checks. */
  checks = true;
  permissions: Record<string, unknown> = {
    reader: { permission: 'read', user: { id: 11, type: 'User' } },
    writer: { permission: 'write', user: { id: 12, type: 'User' } },
  };
  /** Whether each query has asked for the checks. */
  queries: boolean[] = [];
  lookups: string[] = [];

  readonly gh: Gh = async (args, { input } = {}) => {
    const [command, option, host, path = '', ...rest] = args;
    assert.deepEqual([command, option, host], ['api', '--hostname', 'github.com']);
    if (path === 'graphql') {
      assert.deepEqual(rest, ['--method', 'POST', '--input', '-']);
      return JSON.stringify(this.answer(input ?? ''));
    }
    assert.deepEqual([rest, input], [[], undefined], 'wrote to GitHub');
    const [, login = ''] = /^repos\/sample\/test\/collaborators\/([^/]+)\/permission$/.exec(path) ?? [];
    assert.notEqual(login, '', path);
    this.lookups.push(login);
    if (!(login in this.permissions)) throw new GitHubError('unavailable');
    return JSON.stringify(this.permissions[login]);
  };

  answer(input: string): object {
    const { query, variables } = JSON.parse(input) as { query: string; variables: Record<string, unknown> };
    assert.match(query, /^query\(/);
    const { ci, ...target } = variables;
    assert.deepEqual(target, { owner: 'sample', name: 'test', number: 2 });
    this.queries.push(ci === true);
    if (ci === true && !this.checks) throw new GitHubError('unavailable');
    const pullRequest = { ...this.pull, ...(ci !== true && { commits: undefined }) };
    return { data: { repository: { pullRequest } }, ...this.extra };
  }

  read(overrides: Partial<Task> = {}, signal?: AbortSignal): Promise<PullFeed> {
    return createGitHub(this.gh).readPullFeed(createPublished(overrides), signal);
  }

  /** Reads and returns who was looked up only now. */
  async look(earlier?: PullFeed): Promise<{ feed: PullFeed; lookups: string[] }> {
    this.lookups = [];
    const feed = await this.read({ pr_feed: earlier });
    return { feed, lookups: this.lookups };
  }
}

function trusted({ comments }: PullFeed): string[] {
  return comments.filter((comment) => comment.trusted).map(({ id }) => id);
}

test('the braces of the query are balanced and it only reads', async () => {
  let sent = '';
  const remote = new Remote();
  const gh: Gh = (args, options) => {
    sent = options?.input ?? '';
    return remote.gh(args, options);
  };
  await createGitHub(gh).readPullFeed(createPublished());
  const { query } = JSON.parse(sent) as { query: string };
  let depth = 0;
  for (const character of query) {
    if (character === '{') depth++;
    if (character === '}') depth--;
    assert.ok(depth >= 0);
  }
  assert.equal(depth, 0);
  assert.doesNotMatch(query, /mutation|undefined/);
});

test('a quiet pull request costs one request', async () => {
  const remote = new Remote();
  const expected = { head, status: 'open', draft: true, ci: 'success', comments: [], partial: false };
  assert.deepEqual(await remote.read(), expected);
  assert.deepEqual([remote.queries, remote.lookups], [[true], []]);
});

test('only the recorded commit from the branch of the task keeps its state', async () => {
  const changes: [change: Record<string, unknown>, intact: boolean][] = [
    [{}, true],
    [{ headRepository: { url: `https://github.com/${repo.toUpperCase()}` } }, true],
    [{ headRefOid: other, commits: checksOf(null, other) }, false],
    [{ baseRefName: 'release' }, false],
    [{ headRefName: 'feature' }, false],
    [{ headRepository: { url: 'https://github.com/other/test' } }, false],
    [{ headRepository: null }, false],
  ];
  for (const [state, status] of [
    ['OPEN', 'open'],
    ['CLOSED', 'closed'],
    ['MERGED', 'merged'],
  ] as const) {
    for (const [change, intact] of changes) {
      const remote = new Remote();
      Object.assign(remote.pull, { state, isDraft: false }, change);
      const feed = await remote.read();
      assert.equal(feed.status, intact ? status : 'changed', JSON.stringify(change));
      assert.equal(feed.foreign_merge, !intact && status === 'merged' ? true : undefined);
      assert.deepEqual([feed.head, feed.draft], [change.headRefOid ?? head, false]);
    }
  }
});

test('an approving review is no merge', async () => {
  const remote = new Remote();
  remote.pull.reviews = list([review('a', 'APPROVED', { body: '' }), review('b', 'APPROVED')]);
  const { status, comments } = await remote.read();
  assert.equal(status, 'open');
  // Without a text there is nothing to read. With one, it is an ordinary review.
  const found = comments.map(({ id, request_changes: requested }) => [id, requested]);
  assert.deepEqual(found, [['b', undefined]]);
});

test('an approval ends only the earlier requests of the same account', async () => {
  const later = '2030-01-03T00:00:00Z';
  const request = (overrides: object = {}): object => review('request', 'CHANGES_REQUESTED', overrides);
  const approval = (overrides: object = {}): object =>
    review('approval', 'APPROVED', { body: '', createdAt: late, publishedAt: late, ...overrides });
  const open = [['request', true]];
  const cases: [name: string, reviews: object[], expected: unknown[][]][] = [
    ['no approval', [request()], open],
    ['a bare approval', [request(), approval()], []],
    ['a request without a text', [request({ body: '' }), approval()], []],
    ['a request about an earlier version', [request({ commit: { oid: other } }), approval()], []],
    ['several requests', [request(), review('second', 'CHANGES_REQUESTED'), approval()], []],
    ['another order in the list', [approval(), request()], []],
    ['an approval with a text', [request(), approval({ body: 'fine' })], [['approval', undefined]]],
    ['a new name', [request(), approval({ author: { ...writer, login: 'renamed' } })], []],
    ['the name of someone else', [request(), approval({ author: { ...writer, databaseId: 13 } })], open],
    ['another person', [request(), approval({ author: reader })], open],
    ['deleted accounts', [request({ author: null }), approval({ author: null })], open],
    ['an ordinary review', [request(), approval({ state: 'COMMENTED' })], open],
    ['an approval that is not sent', [request(), approval({ state: 'PENDING' })], open],
    ['a dismissed approval', [request(), approval({ state: 'DISMISSED' })], open],
    ['a hidden approval', [request(), approval({ isMinimized: true })], open],
    // What GitHub does not say is no approval.
    ['an unknown visibility', [request(), approval({ isMinimized: undefined })], open],
    ['an approval without a time', [request(), approval({ publishedAt: null })], open],
    ['a request without a time', [request({ publishedAt: null }), approval()], open],
    ['the same time', [request({ publishedAt: late }), approval()], open],
    // A draft can be older than the approval and still be sent after it.
    ['a later request', [request({ publishedAt: later }), approval()], open],
    [
      'a request on both sides',
      [review('first', 'CHANGES_REQUESTED'), approval(), request({ publishedAt: later })],
      open,
    ],
    [
      'an older approval that was edited',
      [request({ publishedAt: late }), approval({ publishedAt: early, lastEditedAt: later })],
      open,
    ],
    ['a second approval after a dismissed one', [request(), approval({ state: 'DISMISSED' }), approval()], []],
    // The request stays settled, but nobody has approved the new text.
    ['a request edited since', [request({ lastEditedAt: later }), approval()], [['request', undefined]]],
    ['a request emptied since', [request({ body: '', lastEditedAt: later }), approval()], []],
    ['a request edited before', [request({ lastEditedAt: early }), approval()], []],
  ];
  for (const [name, reviews, expected] of cases) {
    const remote = new Remote();
    remote.pull.reviews = list(reviews);
    const { comments, partial, status } = await remote.read();
    const found = comments.map(({ id, request_changes: requested }) => [id, requested]);
    assert.deepEqual([found, partial, status], [expected, false, 'open'], name);
    assert.equal(remote.queries.length, 1, name);
  }
});

test('an approval leaves open threads and comments, and names what is missing', async () => {
  const remote = new Remote();
  remote.pull.comments = list([post('talk')]);
  const approval = review('approval', 'APPROVED', { body: '', publishedAt: late });
  remote.pull.reviews = list([review('request', 'CHANGES_REQUESTED'), approval], true);
  remote.pull.reviewThreads = list([
    thread([reply('open', { pullRequestReview: holder({ state: 'CHANGES_REQUESTED' }) })]),
    thread([reply('resolved')], { isResolved: true }),
  ]);
  const feed = await remote.read();
  assert.deepEqual([trusted(feed), feed.partial], [['talk', 'open'], true]);
});

test('a dismissed approval brings the request back', async () => {
  const remote = new Remote();
  const request = review('request', 'CHANGES_REQUESTED');
  const approval = review('approval', 'APPROVED', { body: '', publishedAt: late });
  remote.pull.reviews = list([request]);
  const first = await remote.look();
  remote.pull.reviews = list([request, approval]);
  const second = await remote.look(first.feed);
  // Nothing is left to ask about, so the approval costs no request either.
  assert.deepEqual([second.feed.comments, second.lookups], [[], []]);
  remote.pull.reviews = list([request, { ...approval, state: 'DISMISSED' }]);
  assert.deepEqual((await remote.look(second.feed)).feed, first.feed);
});

test('the checks only count for the present commit', async () => {
  const cases: [commits: object, ci: PullFeed['ci']][] = [
    [checksOf(null), 'none'],
    [checksOf({ state: 'SUCCESS' }), 'success'],
    [checksOf({ state: 'PENDING' }), 'pending'],
    [checksOf({ state: 'EXPECTED' }), 'pending'],
    [checksOf({ state: 'FAILURE' }), 'failure'],
    [checksOf({ state: 'ERROR' }), 'failure'],
    [checksOf({ state: 'OTHER' }), 'unknown'],
    [checksOf({ state: 'SUCCESS' }, other), 'unknown'],
    [{ nodes: [] }, 'unknown'],
  ];
  for (const [commits, ci] of cases) {
    const remote = new Remote();
    remote.pull.commits = commits;
    assert.equal((await remote.read()).ci, ci, JSON.stringify(commits));
  }
});

test('a login that may not read the checks still gets the posts', async () => {
  const remote = new Remote();
  remote.checks = false;
  remote.pull.comments = list([post('a')]);
  const { ci, comments, partial } = await remote.read();
  assert.deepEqual([ci, comments.length, partial], ['unknown', 1, false]);
  assert.deepEqual(remote.queries, [true, false]);
});

test('every kind of post keeps its author, its place and its version', async () => {
  const remote = new Remote();
  remote.pull.comments = list([post('talk', { lastEditedAt: late })]);
  remote.pull.reviews = list([
    review('request', 'CHANGES_REQUESTED', { body: '' }),
    review('remark', 'COMMENTED', { commit: null, author: reader }),
    review('earlier', 'COMMENTED', { commit: { oid: other } }),
  ]);
  remote.pull.reviewThreads = list([
    thread([reply('line'), reply('answer', { author: null, publishedAt: late })]),
    thread([reply('old', { originalCommit: { oid: other } })], { isOutdated: true, line: null }),
    // The number would point at another line of the present file.
    thread([reply('removed', { originalCommit: null })], { diffSide: 'LEFT' }),
    thread([reply('file')], { line: null }),
  ]);
  const { comments, partial } = await remote.read();
  const common = { author: 'writer', updated_at: early, trusted: true };
  const expected = [
    { id: 'talk', kind: 'comment', updated_at: late },
    { id: 'request', kind: 'review', body: '', head, request_changes: true },
    // Without a commit, nothing says that it is about the present version.
    {
      id: 'remark',
      kind: 'review',
      author: 'reader',
      trusted: false,
      permission: 'refused',
      outdated: true,
    },
    { id: 'earlier', kind: 'review', head: other },
    { id: 'line', kind: 'line', head, path: 'src/a.ts', line: 7 },
    {
      id: 'answer',
      kind: 'line',
      head,
      path: 'src/a.ts',
      line: 7,
      author: 'ghost',
      updated_at: late,
      trusted: false,
    },
    { id: 'old', kind: 'line', head: other, path: 'src/a.ts', outdated: true },
    { id: 'removed', kind: 'line', path: 'src/a.ts', outdated: true },
    { id: 'file', kind: 'line', head, path: 'src/a.ts' },
  ].map((entry) => ({ ...common, body: `text of ${entry.id}`, url: `${link}#${entry.id}`, ...entry }));
  assert.deepEqual(comments, expected);
  assert.equal(partial, false);
});

test('a reply is about the present version only if its review names that version', async () => {
  const answer = (id: string, pullRequestReview: object | null): object =>
    reply(id, { originalCommit: { oid: other }, replyTo: { id: 'start' }, pullRequestReview });
  for (const isOutdated of [true, false]) {
    const remote = new Remote();
    const comments = [
      // It starts the thread, so it is about the commit that it was written on.
      reply('start', { originalCommit: { oid: other } }),
      answer('before', holder({ commit: { oid: other } })),
      answer('unnamed', holder({ commit: null })),
      answer('alone', null),
      answer('after', holder()),
      reply('lost', { originalCommit: null, replyTo: { id: 'start' }, pullRequestReview: null }),
    ];
    remote.pull.reviewThreads = list([thread(comments, { isOutdated })]);
    const feed = await remote.read();
    const found = feed.comments.map(({ id, head: version, outdated }) => [id, version, outdated]);
    const moved = isOutdated ? true : undefined;
    assert.deepEqual(found, [
      ['start', other, moved],
      ['before', other, moved],
      ['unnamed', other, moved],
      ['alone', other, moved],
      ['after', head, undefined],
      ['lost', undefined, true],
    ]);
  }
});

test('unsent, hidden, dismissed and resolved posts ask for nothing', async () => {
  const remote = new Remote();
  remote.pull.comments = list([post('hidden', { isMinimized: true })]);
  remote.pull.reviews = list([
    review('unsent', 'PENDING'),
    review('container', 'COMMENTED', { body: '' }),
    review('dismissed', 'DISMISSED'),
    review('concealed', 'CHANGES_REQUESTED', { isMinimized: true }),
  ]);
  remote.pull.reviewThreads = list([
    thread([reply('resolved')], { isResolved: true, comments: list([reply('resolved')], true) }),
    thread([reply('draft', { state: 'PENDING' }), reply('spam', { isMinimized: true })]),
    // GitHub still shows the comments of such a review as usual.
    thread([
      reply('of-dismissed', { pullRequestReview: holder({ state: 'DISMISSED' }) }),
      reply('of-concealed', { pullRequestReview: holder({ isMinimized: true }) }),
    ]),
  ]);
  const { comments, partial } = await remote.read();
  assert.deepEqual([comments, partial, remote.lookups], [[], false, []]);
});

test('only a person whom GitHub lets write is trusted', async () => {
  const user = { id: 12, type: 'User' };
  const cases: [permission: unknown, expected: boolean, partial: boolean][] = [
    [{ permission: 'admin', user }, true, false],
    [{ permission: 'write', user }, true, false],
    [{ permission: 'read', user }, false, false],
    [{ permission: 'none', user: null }, false, false],
    [{ permission: 'write', user: { id: 12, type: 'Bot' } }, false, false],
    // Somebody else has the login by now.
    [{ permission: 'admin', user: { id: 13, type: 'User' } }, false, true],
    [{ permission: 'admin', user: null }, false, true],
    [{ user }, false, true],
  ];
  for (const [permission, expected, partial] of cases) {
    const remote = new Remote();
    remote.permissions.writer = permission;
    // What a post says about its author proves nothing.
    remote.pull.comments = list([post('a', { authorAssociation: 'OWNER', viewerDidAuthor: true })]);
    const feed = await remote.read();
    const found = [trusted(feed).length === 1, feed.partial];
    assert.deepEqual(found, [expected, partial], JSON.stringify(permission));
  }
});

test('an app, an organization and a deleted account are never looked up', async () => {
  const remote = new Remote();
  const authors = [
    null,
    { __typename: 'Bot', login: 'writer' },
    { __typename: 'Organization', login: 'writer' },
    { __typename: 'Mannequin', login: 'writer' },
  ];
  remote.pull.comments = list(authors.map((author, index) => post(`p${index}`, { author })));
  const feed = await remote.read();
  assert.deepEqual([feed.comments.length, trusted(feed), feed.partial], [4, [], false]);
  assert.deepEqual(remote.lookups, []);
});

test('an author is looked up once, and again only for a new or edited post', async () => {
  const remote = new Remote();
  remote.pull.comments = list([post('a'), post('b'), post('c', { author: reader })]);
  const first = await remote.look();
  assert.deepEqual(first.lookups, ['writer', 'reader']);
  assert.deepEqual([trusted(first.feed), first.feed.partial], [['a', 'b'], false]);

  // The same pull request gives the same feed.
  assert.deepEqual(await remote.look(first.feed), { feed: first.feed, lookups: [] });

  // The permission was withdrawn. The new answer also counts for what was written before.
  remote.permissions.writer = { permission: 'read', user: { id: 12, type: 'User' } };
  remote.pull.comments = list([post('a'), post('b', { body: 'other', lastEditedAt: late }), post('d')]);
  const second = await remote.look(first.feed);
  assert.deepEqual([trusted(second.feed), second.lookups], [[], ['writer']]);

  // Neither a confirmation nor a refusal outlasts an edit, also after an incomplete look.
  const changed = [
    post('a', { body: 'other' }),
    post('a', { lastEditedAt: late }),
    post('a', { author: { ...writer, login: 'reader' } }),
    post('c', { author: reader, body: 'other' }),
    post('c', { author: reader, lastEditedAt: late }),
  ];
  for (const comment of changed) {
    remote.pull.comments = list([comment]);
    const { lookups } = await remote.look({ ...first.feed, partial: true });
    assert.equal(lookups.length, 1, JSON.stringify(comment));
  }
});

test('a failed lookup trusts nobody, ends the others and is repeated', async () => {
  const remote = new Remote();
  const { writer: permission } = remote.permissions;
  delete remote.permissions.writer;
  remote.pull.comments = list([post('a'), post('b', { author: reader }), post('c')]);
  const first = await remote.look();
  assert.deepEqual([trusted(first.feed), first.feed.partial, first.lookups], [[], true, ['writer']]);
  assert.equal(first.feed.comments.length, 3);

  remote.permissions.writer = permission;
  const second = await remote.look(first.feed);
  assert.deepEqual([trusted(second.feed), second.feed.partial], [['a', 'c'], false]);

  // Whatever GitHub has answered stays, also if that look was incomplete.
  const third = await remote.look({ ...second.feed, partial: true });
  assert.deepEqual([third.feed, third.lookups], [second.feed, []]);

  // A record without the reason does not tell a refusal from a missing answer.
  const comments = second.feed.comments.map((comment) => ({ ...comment, permission: undefined }));
  const fourth = await remote.look({ ...second.feed, comments, partial: true });
  assert.deepEqual([fourth.feed, fourth.lookups], [second.feed, ['reader']]);
});

test('a lookup that fails every time does not keep the others from an answer', async () => {
  const remote = new Remote();
  delete remote.permissions.reader;
  remote.pull.comments = list([post('a', { author: reader }), post('b')]);
  const first = await remote.look();
  assert.deepEqual([trusted(first.feed), first.lookups], [[], ['reader']]);

  const second = await remote.look(first.feed);
  assert.deepEqual([trusted(second.feed), second.lookups], [['b'], ['writer', 'reader']]);
  assert.equal(second.feed.partial, true);

  // It is still repeated, and nothing changes in the meantime.
  assert.deepEqual(await remote.look(second.feed), { feed: second.feed, lookups: ['reader'] });
});

test('whatever exceeds a limit is named as missing', async () => {
  const lists: Record<string, object> = {
    comments: list([post('a')], true),
    reviews: list([review('a', 'COMMENTED')], true),
    reviewThreads: list([thread([reply('a')])], true),
  };
  for (const [name, value] of Object.entries(lists)) {
    const remote = new Remote();
    remote.pull[name] = value;
    const feed = await remote.read();
    assert.deepEqual([trusted(feed), feed.partial], [['a'], true], name);
  }
  const answers = new Remote();
  answers.pull.reviewThreads = list([thread([], { comments: list([reply('a')], true) })]);
  assert.equal((await answers.read()).partial, true);

  const long = new Remote();
  // The cut must not split a character that takes two units.
  const limit = '𠮷'.repeat(maxPullCommentLength);
  long.pull.comments = list([post('fits', { body: limit }), post('long', { body: `${limit}𠮷` })]);
  const { comments, partial } = await long.read();
  const cut = comments.map(({ body, truncated }) => [body === limit, truncated]);
  assert.deepEqual(cut, [
    [true, undefined],
    [true, true],
  ]);
  assert.equal(partial, false);

  const people = Array.from({ length: 21 }, (_, index) => ({
    __typename: 'User',
    login: `person-${index}`,
    databaseId: 100 + index,
  }));
  // The next look goes on with the rest, whatever GitHub has answered about the others.
  for (const [permission, allowed] of [
    ['write', 20],
    ['read', 0],
  ] as const) {
    const crowd = new Remote();
    for (const { login, databaseId: id } of people) {
      const own = login === 'person-20' ? 'write' : permission;
      crowd.permissions[login] = { permission: own, user: { id, type: 'User' } };
    }
    crowd.pull.comments = list(people.map((author) => post(author.login, { author })));
    const first = await crowd.look();
    const counts = [trusted(first.feed).length, first.feed.partial, first.lookups.length];
    assert.deepEqual(counts, [allowed, true, 20]);
    const second = await crowd.look(first.feed);
    assert.deepEqual([trusted(second.feed).length, second.feed.partial], [allowed + 1, false]);
    assert.deepEqual(second.lookups, ['person-20']);
  }
});

test('an answer that is not clear is no feed', async () => {
  const cases: [(remote: Remote) => void, GitHubFailure][] = [
    // GitHub can add errors to an answer that otherwise looks complete.
    [(remote) => (remote.extra = { errors: [{ type: 'FORBIDDEN' }] }), 'unavailable'],
    [(remote) => (remote.extra = { data: null }), 'unavailable'],
    [(remote) => (remote.extra = { data: { repository: null } }), 'unavailable'],
    [(remote) => (remote.extra = { data: { repository: { pullRequest: null } } }), 'unavailable'],
    [(remote) => (remote.pull.number = 3), 'unavailable'],
    [(remote) => (remote.pull.url = undefined), 'unavailable'],
    // The repository was renamed or transferred.
    [(remote) => (remote.pull.url = 'https://github.com/other/test/pull/2'), 'renamed'],
    [(remote) => (remote.pull.state = 'OTHER'), 'unavailable'],
    [(remote) => (remote.pull.headRefOid = ''), 'unavailable'],
    [(remote) => (remote.pull.comments = undefined), 'unavailable'],
    [(remote) => (remote.pull.reviews = null), 'unavailable'],
    [(remote) => (remote.pull.reviewThreads = { nodes: [] }), 'unavailable'],
    [(remote) => (remote.pull.comments = list([null])), 'unavailable'],
    [(remote) => (remote.pull.comments = list([post('a', { body: undefined })])), 'unavailable'],
    [(remote) => (remote.pull.comments = list([post('a', { createdAt: 'soon' })])), 'unavailable'],
    [(remote) => (remote.pull.comments = list([post('a', { url: 'https://example.com/' })])), 'unavailable'],
    [(remote) => (remote.pull.comments = list([post('a', { author: { __typename: 'User' } })])), 'unavailable'],
  ];
  for (const [change, code] of cases) {
    const remote = new Remote();
    change(remote);
    await assert.rejects(remote.read(), failsWith(code), String(change));
  }
  const offline = createGitHub(() => Promise.reject(new GitHubError('unavailable')));
  await assert.rejects(offline.readPullFeed(createPublished()), failsWith('unavailable'));
});

test('an abort ends the look without another request or a partial feed', async () => {
  for (const last of ['graphql', 'permission']) {
    const stop = new AbortController();
    const remote = new Remote();
    remote.pull.comments = list([post('a'), post('b', { author: reader })]);
    let calls = 0;
    const gh: Gh = (args, options) => {
      assert.equal(options?.signal, stop.signal);
      calls++;
      if (!args.some((arg) => arg.endsWith(last))) return remote.gh(args, options);
      stop.abort();
      return Promise.reject(new GitHubError('unavailable'));
    };
    const look = createGitHub(gh).readPullFeed(createPublished(), stop.signal);
    await assert.rejects(look, failsWith('unavailable'));
    assert.equal(calls, last === 'graphql' ? 1 : 2);
  }
});

test('nothing is asked without the address and the commit of the task', async () => {
  const unreachable = createGitHub(() => assert.fail('contacted GitHub'));
  const cases: [Partial<Task>, GitHubFailure][] = [
    [{ github: undefined }, 'target'],
    [{ github: 'sample/../test' }, 'target'],
    [{ branch: '' }, 'target'],
    [{ published_url: undefined }, 'target'],
    [{ published_url: 'https://github.com/sample/other/pull/2' }, 'target'],
    [{ published_url: `https://example.com/${repo}/pull/2` }, 'target'],
    // A revision is under way, or the publication could not be inspected.
    [{ pr_head: undefined }, 'unrecorded'],
    [{ pr_head: undefined, pr_previous: head }, 'unrecorded'],
    [{ pr_head: 'main' }, 'unrecorded'],
  ];
  for (const [change, code] of cases) {
    const look = unreachable.readPullFeed(createPublished(change));
    await assert.rejects(look, failsWith(code), JSON.stringify(change));
  }
});
