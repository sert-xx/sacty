import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGitHub } from '../../src/github.js';
import type { GitHub } from '../../src/github.js';
import { base, base64, failsWith, repo } from './support.js';

const tree = 'c'.repeat(40);
const blob = 'd'.repeat(40);

/** Answers reads by path. Any other request fails the test. */
function serve(replies: Record<string, unknown>): GitHub {
  return createGitHub(async (args) => {
    const [command, option, host, path = '', ...rest] = args;
    assert.deepEqual([command, option, host, rest], ['api', '--hostname', 'github.com', []]);
    assert.ok(Object.hasOwn(replies, path), path);
    return JSON.stringify(replies[path]);
  });
}

const unreachable = createGitHub(() => assert.fail('contacted GitHub'));

const issue = {
  number: 1,
  title: '在庫の修正',
  body: '本文',
  state: 'open',
  html_url: `https://github.com/${repo}/issues/1`,
  user: { login: 'writer', id: 4321, type: 'User' },
};

function readIssue(changes: object) {
  return serve({ [`repos/${repo}/issues/1`]: { ...issue, ...changes } }).issue(repo, 1);
}

test('an issue keeps its author under the number that GitHub assigned', async () => {
  assert.deepEqual(await readIssue({}), {
    title: issue.title,
    body: issue.body,
    url: issue.html_url,
    author: { id: '4321', name: 'writer', source: 'github' },
  });
  // A renamed account is the same author.
  assert.equal((await readIssue({ user: { login: 'renamed', id: 4321 } })).author?.id, '4321');
  assert.equal((await readIssue({ user: { login: 'helper[bot]', id: 7 } })).author?.name, 'helper[bot]');
});

test('a deleted author stays unknown', async () => {
  for (const user of [null, { login: 'ghost', id: 10137 }]) {
    assert.ok(!('author' in (await readIssue({ user }))));
  }
});

test('an issue without a text is accepted', async () => {
  assert.equal((await readIssue({ body: null })).body, '');
});

test('only an open issue of the requested repository is accepted', async () => {
  for (const changes of [
    { state: 'closed' },
    { number: 2 },
    { pull_request: {} },
    { html_url: 'https://github.com/other/test/issues/1' },
    { html_url: undefined },
  ]) {
    await assert.rejects(readIssue(changes), failsWith('issue'), JSON.stringify(changes));
  }
  for (const changes of [
    { title: null },
    { body: 1 },
    { user: 'writer' },
    { user: { login: 'writer' } },
    { user: { login: 'writer', id: '4321' } },
    { user: { login: 'writer', id: 0 } },
    { user: { login: 'wri\u202eter', id: 4321 } },
  ]) {
    await assert.rejects(readIssue(changes), failsWith('unavailable'), JSON.stringify(changes));
  }
});

test('an invalid target is rejected before any request', async () => {
  for (const name of ['', 'test', 'sample/..', 'sample/.', '-sample/test', 'sample/test/x', 'sample/t?x']) {
    await assert.rejects(unreachable.issue(name, 1), failsWith('unavailable'), name);
    await assert.rejects(unreachable.resolve(name, 'main'), failsWith('unavailable'), name);
    await assert.rejects(unreachable.inventory(name, base, undefined), failsWith('unavailable'), name);
  }
  for (const number of [0, -1, 1.5]) {
    await assert.rejects(unreachable.issue(repo, number), failsWith('issue'));
  }
  await assert.rejects(unreachable.resolve(repo, ''), failsWith('unavailable'));
  await assert.rejects(unreachable.inventory(repo, 'main', undefined), failsWith('unavailable'));
  await assert.rejects(unreachable.inventory(repo, base, ['../other']), /source_paths/);
});

test('a branch is resolved by its exact name', async () => {
  const path = `repos/${repo}/git/matching-refs/heads/release%2F1`;
  const longer = { ref: 'refs/heads/release/10', object: { sha: tree } };
  const exact = { ref: 'refs/heads/release/1', object: { sha: base } };
  assert.equal(await serve({ [path]: [longer, exact] }).resolve(repo, 'release/1'), base);
  for (const reply of [[], [longer], [{ ...exact, object: { sha: 'main' } }], { message: 'unexpected' }]) {
    await assert.rejects(serve({ [path]: reply }).resolve(repo, 'release/1'), failsWith('unavailable'));
  }
});

function serveTree(entries: object[], changes: object = {}): GitHub {
  return serve({
    [`repos/${repo}/git/commits/${base}`]: { sha: base, tree: { sha: tree }, parents: [] },
    [`repos/${repo}/git/trees/${tree}?recursive=1`]: {
      sha: tree,
      truncated: false,
      tree: entries,
      ...changes,
    },
  });
}

test('an inventory lists only regular files that may be read', async () => {
  const file = { type: 'blob', mode: '100644', sha: blob, size: 3 };
  const github = serveTree([
    { ...file, path: 'src/a.ts' },
    { ...file, path: 'src/run.sh', mode: '100755' },
    { ...file, path: 'src/link', mode: '120000' },
    { ...file, path: 'src/.env' },
    { ...file, path: 'docs/a.md' },
    { path: 'src', type: 'tree', mode: '040000', sha: tree },
    { path: 'src/module', type: 'commit', mode: '160000', sha: base },
  ]);
  assert.deepEqual(await github.inventory(repo, base, ['src']), [
    { path: 'src/a.ts', oid: blob, size: 3 },
    { path: 'src/run.sh', oid: blob, size: 3 },
  ]);
});

test('an incomplete inventory is not used', async () => {
  const file = { path: 'a.ts', type: 'blob', mode: '100644', sha: blob, size: 3 };
  // The login is fine here, so the failure must not be reported like one of the login.
  const cut = serveTree([file], { truncated: true });
  await assert.rejects(cut.inventory(repo, base, undefined), failsWith('truncated'));
  for (const github of [
    serveTree([file], { truncated: undefined }),
    serveTree([file], { sha: base }),
    serveTree([{ ...file, size: undefined }]),
    serveTree([{ ...file, sha: 'main' }]),
  ]) {
    await assert.rejects(github.inventory(repo, base, undefined), failsWith('unavailable'));
  }
});

test('the selected parts of a very large repository are listed on their own', async () => {
  const [apps, web] = ['e'.repeat(40), 'f'.repeat(40)];
  const file = { type: 'blob', mode: '100644', sha: blob, size: 3 };
  const directory = { type: 'tree', mode: '040000' };
  const trees: Record<string, object> = {
    [`${tree}?recursive=1`]: { truncated: true, tree: [{ ...file, path: 'a.ts' }] },
    [tree]: {
      tree: [
        { ...directory, path: 'apps', sha: apps },
        { ...file, path: 'package.json' },
      ],
    },
    [apps]: { tree: [{ ...directory, path: 'web', sha: web }] },
    [`${web}?recursive=1`]: {
      tree: [
        { ...file, path: 'src/a.ts' },
        { ...file, path: '.env' },
      ],
    },
  };
  const replies = Object.entries(trees).map(([name, reply]) => [
    `repos/${repo}/git/trees/${name}`,
    { sha: name.slice(0, 40), truncated: false, ...reply },
  ]);
  const complete: Record<string, unknown> = {
    [`repos/${repo}/git/commits/${base}`]: { sha: base, tree: { sha: tree }, parents: [] },
    ...Object.fromEntries(replies),
  };
  const github = serve(complete);
  assert.deepEqual(await github.inventory(repo, base, ['apps/web', 'package.json', 'absent']), [
    { path: 'apps/web/src/a.ts', oid: blob, size: 3 },
    { path: 'package.json', oid: blob, size: 3 },
  ]);
  // Nothing narrows this list, so it would be incomplete.
  await assert.rejects(github.inventory(repo, base, undefined), failsWith('truncated'));

  // A part that is cut off itself, or a directory on the way to it, is not used either.
  for (const [name, sha] of [
    [`${web}?recursive=1`, web],
    [apps, apps],
  ]) {
    const cut = serve({
      ...complete,
      [`repos/${repo}/git/trees/${name}`]: { sha, truncated: true, tree: [] },
    });
    await assert.rejects(cut.inventory(repo, base, ['apps/web']), failsWith('truncated'), name);
  }
});

test('a manifest must match its inventory entry', async () => {
  const entry = { path: 'package.json', oid: blob, size: 2 };
  const reply = { sha: blob, encoding: 'base64', content: `${base64('{}')}\n` };
  const read = (changes: object) =>
    serve({ [`repos/${repo}/git/blobs/${blob}`]: { ...reply, ...changes } }).manifestFile(repo, entry);
  assert.equal((await read({})).toString(), '{}');
  for (const changes of [{ sha: tree }, { encoding: 'utf-8' }, { content: base64('{ }') }, { content: '?' }]) {
    await assert.rejects(read(changes), failsWith('unavailable'), JSON.stringify(changes));
  }
  for (const changes of [{ path: '.env' }, { oid: 'main' }, { size: 5 * 1024 * 1024 }]) {
    await assert.rejects(unreachable.manifestFile(repo, { ...entry, ...changes }), failsWith('unavailable'));
  }
});
