import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { PublicationError, type PublicationRejection } from '@sacty/contracts/backend';

import { publish } from '../../src/github/publish.js';
import { branches, commit, creations, fixture, git, head, publication, type Row, token } from './support.js';

const files: readonly Row[] = [
  ['100644', 'src/a', 'one\n'],
  ['100755', 'src/tool', '#!/bin/sh\n'],
  ['100644', '.env', 'synthetic'],
];

/** Without a code, the failure must leave the outcome open. */
function proves(code?: PublicationRejection): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof Error);
    return code === (error instanceof PublicationError ? error.code : undefined);
  };
}

test('an approved change becomes a draft on its own branch', async (t) => {
  const { remote, temporary, state, calls, leftovers } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  const published = await publish(approved, token);

  assert.deepEqual(branches(remote), [head, 'main']);
  assert.equal(git(remote, ['rev-parse', 'main']), base);
  assert.equal(git(remote, ['rev-parse', head]), published);
  assert.equal(git(remote, ['rev-parse', `${head}^`]), base);
  assert.equal(git(remote, ['log', '-1', '--format=%B', head]), approved.message);
  const changes = git(remote, ['diff', '--name-status', base, head]);
  assert.equal(changes, 'M\tsrc/a\nA\tsrc/new file');
  assert.equal(git(remote, ['show', `${head}:src/a`]), 'two');

  const log = await calls();
  const [creation = '', ...others] = creations(log);
  assert.equal(others.length, 0);
  assert.match(creation, /\/pulls --include --method POST --input -$/);
  const { title, body } = approved;
  const request = JSON.parse(await readFile(join(state, 'request'), 'utf8')) as unknown;
  assert.deepEqual(request, { title, body, head, base: 'main', draft: true });

  assert.match(await readFile(join(state, 'login'), 'utf8'), new RegExp(`^${token}\\|${temporary}/`));
  assert.ok(log.every((call) => !call.includes(token)));
  assert.deepEqual(await leftovers(), []);
});

test('without a token the prepared login is used', async (t) => {
  const { remote, state } = await fixture(t);
  await publish(await publication(commit(remote, 'main', files)), '');
  assert.equal(await readFile(join(state, 'login'), 'utf8'), '|/auth');
});

test('a repeated call continues after a lost response', async (t) => {
  const { remote, state, calls, leftovers } = await fixture(t);
  const approved = await publication(commit(remote, 'main', files));

  await writeFile(join(state, 'lose-push'), '');
  await assert.rejects(publish(approved, token), proves());
  const pushed = git(remote, ['rev-parse', head]);
  assert.equal(creations(await calls()).length, 0);
  await rm(join(state, 'lose-push'));

  await writeFile(join(state, 'lose-create'), '');
  await assert.rejects(publish(approved, token), proves());
  await rm(join(state, 'lose-create'));

  assert.equal(await publish(approved, token), pushed);
  assert.equal(await publish(approved, token), pushed);
  assert.equal(git(remote, ['rev-parse', head]), pushed);
  assert.equal(creations(await calls()).length, 1);
  assert.deepEqual(await leftovers(), []);
});

test('an earlier draft is confirmed without a write after the base has moved on', async (t) => {
  const { remote, state, calls } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  await writeFile(join(state, 'lose-create'), '');
  await assert.rejects(publish(approved, token));
  const pushed = git(remote, ['rev-parse', head]);

  commit(remote, 'main', [...files, ['100644', 'src/b', 'later\n']], base);
  assert.equal(await publish(approved, token), pushed);
  await assert.rejects(publish({ ...approved, message: 'other' }, token), /別の内容/);

  // The branch of a closed draft can be deleted. It must not appear again.
  git(remote, ['update-ref', '-d', `refs/heads/${head}`]);
  await assert.rejects(publish(approved, token), /PR のブランチ/);
  assert.deepEqual(branches(remote), ['main']);
  const log = await calls();
  assert.equal(log.filter((call) => call.includes(' push ')).length, 1);
  assert.equal(creations(log).length, 1);
});

test('a branch without a draft is not continued on a moved base', async (t) => {
  const { remote, state, calls } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  await writeFile(join(state, 'lose-push'), '');
  await assert.rejects(publish(approved, token));
  await rm(join(state, 'lose-push'));

  commit(remote, 'main', [...files, ['100644', 'src/b', 'later\n']], base);
  await assert.rejects(publish(approved, token), /基準ブランチ/);
  assert.equal(creations(await calls()).length, 0);
});

test('a branch with another content, message or parent is left alone', async (t) => {
  const { remote, calls } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  const published = await publish(approved, token);

  await assert.rejects(publish(await publication(base, 'other\n'), token), /別の内容/);
  await assert.rejects(publish({ ...approved, message: 'other' }, token), /別の内容/);
  assert.equal(git(remote, ['rev-parse', head]), published);

  const tree = git(remote, ['rev-parse', `${published}^{tree}`]);
  const unrelated = git(remote, ['commit-tree', '-m', approved.message, tree]);
  git(remote, ['update-ref', `refs/heads/${head}`, unrelated]);
  await assert.rejects(publish(approved, token), /別の内容/);
  assert.equal(git(remote, ['rev-parse', head]), unrelated);
  assert.equal(creations(await calls()).length, 1);
});

test('nothing is written if the approved base or target no longer matches', async (t) => {
  const { remote, state, calls } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);

  await writeFile(join(state, 'name'), 'other/example\n');
  await assert.rejects(publish(approved, token), /リポジトリ/);
  await writeFile(join(state, 'name'), 'Test/Example\n');

  for (const branch of ['missing', '-x', '@{-1}', 'main*', 'a..b']) {
    await assert.rejects(publish({ ...approved, branch }, token), branch);
  }
  await assert.rejects(publish({ ...approved, patch: 'not a patch' }, token));
  await assert.rejects(publish(approved, 'two\nlines'), /認証情報/);
  await assert.rejects(publish(approved, token, AbortSignal.abort()));

  commit(remote, 'main', [...files, ['100644', 'src/b', 'later\n']], base);
  await assert.rejects(publish(approved, token), /基準ブランチ/);

  assert.deepEqual(branches(remote), ['main']);
  const log = await calls();
  assert.ok(!log.some((call) => call.includes(' push ')));
  assert.equal(creations(log).length, 0);
});

test('a failure before the first visible write proves that nothing was published', async (t) => {
  const { remote, state } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  await assert.rejects(publish({ ...approved, patch: 'not a patch' }, token), proves('unwritten'));
  await assert.rejects(publish(approved, token, AbortSignal.abort()), proves('unwritten'));
  // A login without access to pull requests cannot even list them.
  await rm(join(state, 'pulls'));
  await assert.rejects(publish(approved, token), proves('unwritten'));
  await writeFile(join(state, 'pulls'), '[]');
  commit(remote, 'main', [...files, ['100644', 'src/b', 'later\n']], base);
  await assert.rejects(publish(approved, token), proves('unwritten'));
  assert.deepEqual(branches(remote), ['main']);
});

test('only an answer of GitHub makes the failure to create a draft definite', async (t) => {
  const { remote, state } = await fixture(t);
  const approved = await publication(commit(remote, 'main', files));
  const answers: [string, PublicationRejection | undefined][] = [
    ['HTTP/2.0 422 Unprocessable Entity\r\n\r\n{"message":"No draft pull requests"}', 'refused'],
    ['HTTP/2.0 403 Forbidden\r\n\r\n{}', 'refused'],
    ['HTTP/2.0 408 Request Timeout\r\n\r\n', undefined],
    ['HTTP/2.0 502 Bad Gateway\r\n\r\n', undefined],
    ['{"message":"HTTP/2.0 422 "}', undefined],
    ['', undefined],
  ];
  for (const [answer, code] of answers) {
    await writeFile(join(state, 'refuse-create'), answer);
    await assert.rejects(publish(approved, token), proves(code), answer);
  }
  await rm(join(state, 'refuse-create'));

  // GitHub refuses a second draft, for example if another call has just created the first one.
  await writeFile(join(state, 'lose-create'), 'HTTP/2.0 422 Unprocessable Entity\r\n\r\n{}');
  assert.equal(await publish(approved, token), git(remote, ['rev-parse', head]));
});

test('only an answer of the server makes the failure to create a branch definite', async (t) => {
  const { remote, state, calls } = await fixture(t);
  const approved = await publication(commit(remote, 'main', files));
  const address = `fatal: unable to access 'https://github.com/test/example.git/':`;
  const outputs: [string, PublicationRejection | undefined][] = [
    [`remote: Permission denied\n${address} The requested URL returned error: 403\n`, 'refused'],
    [`${address} The requested URL returned error: 502\n`, undefined],
    [`${address} Could not resolve host: github.com\n`, undefined],
    [`remote: ${address} The requested URL returned error: 403\n`, undefined],
    ['fatal: the remote end hung up unexpectedly\n', undefined],
  ];
  for (const [output, code] of outputs) {
    await writeFile(join(state, 'deny-push'), output);
    await assert.rejects(publish(approved, token), proves(code), output);
  }
  await rm(join(state, 'deny-push'));

  // The real Git on both sides, with a repository that only lets the branches of tasks be read.
  git(remote, ['config', 'receive.hideRefs', 'refs/heads/feat']);
  await assert.rejects(publish(approved, token), proves('refused'));
  assert.deepEqual(branches(remote), ['main']);
  assert.equal(creations(await calls()).length, 0);

  // Once the cause is gone, the same call succeeds.
  git(remote, ['config', '--unset', 'receive.hideRefs']);
  assert.equal(await publish(approved, token), git(remote, ['rev-parse', head]));
});

test('an amended commit with the same parent and message is another change', async (t) => {
  const { remote, state } = await fixture(t);
  const base = commit(remote, 'main', files);
  const approved = await publication(base);
  await writeFile(join(state, 'lose-create'), '');
  await assert.rejects(publish(approved, token), proves());

  const amend = (tree: string): string => {
    const amended = git(remote, ['commit-tree', '-p', base, '-m', approved.message, tree]);
    git(remote, ['update-ref', `refs/heads/${head}`, amended]);
    return amended;
  };
  const tree = git(remote, ['rev-parse', `${head}^{tree}`]);
  const amended = amend(git(remote, ['rev-parse', `${base}^{tree}`]));
  await assert.rejects(publish(approved, token), proves('collision'));
  assert.equal(git(remote, ['rev-parse', head]), amended);

  // Only the content counts, not who has committed it.
  const restored = amend(tree);
  assert.equal(await publish(approved, token), restored);
});

test('a longer branch name that ends with the expected one is not mistaken for it', async (t) => {
  const { remote } = await fixture(t);
  const base = commit(remote, 'main', files);
  git(remote, ['update-ref', `refs/heads/copy/refs/heads/${head}`, base]);
  const published = await publish(await publication(base), token);
  assert.equal(git(remote, ['rev-parse', `refs/heads/${head}`]), published);
});

test('a pull request from a fork does not count as the draft', async (t) => {
  const { remote, state, calls } = await fixture(t);
  const approved = await publication(commit(remote, 'main', files));
  await writeFile(join(state, 'pulls'), JSON.stringify([{ headRefName: head, isCrossRepository: true }]));
  await publish(approved, token);
  assert.equal(creations(await calls()).length, 1);

  await writeFile(join(state, 'pulls'), '{}');
  await assert.rejects(publish(approved, token), /既存の PR/);
  assert.equal(creations(await calls()).length, 1);
});
