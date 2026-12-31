import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Publication, PublicationRejection } from '@sacty/contracts/backend';
import { createFile, diffFor } from '@sacty/system/worktree';

import { publish } from '../../src/github/publish.js';
import {
  branches,
  commit,
  creations,
  fixture,
  git,
  head,
  proves,
  publication,
  pull,
  type Row,
  token,
} from './support.js';

const files: readonly Row[] = [
  ['100644', 'src/a', 'one\n'],
  ['100644', 'src/b', 'base\n'],
];
const ref = `refs/heads/${head}`;

/** A published draft and a revision of it. The base has moved on since then. */
async function published(t: TestContext) {
  const setting = await fixture(t);
  const { remote, calls } = setting;
  const base = commit(remote, 'main', files);
  const first = await publish(await publication(base), token);
  commit(remote, 'main', [...files, ['100644', 'src/c', 'later\n']], base);
  // GitHub keeps the commits of a pull request without its branch.
  git(remote, ['update-ref', `refs/pull/${pull.number}/head`, first]);

  const revise = async (content: string, previous: string): Promise<Publication> => {
    return { ...(await publication(base, content)), previous: { head: previous, number: pull.number } };
  };
  /** The pushes since then. Nothing may ever ask for a second draft. */
  const pushes = async (): Promise<string[]> => {
    const log = await calls();
    assert.equal(creations(log).length, 1);
    return log.filter((call) => call.includes(' push ')).slice(1);
  };
  return { ...setting, base, first, revise, revision: await revise('three\n', first), pushes };
}

test('a revision is added to the same draft as a child of what was published', async (t) => {
  const { remote, base, first, revise, revision, pushes, leftovers } = await published(t);
  const main = git(remote, ['rev-parse', 'main']);
  const second = await publish(revision, token);

  assert.deepEqual(branches(remote), [head, 'main']);
  assert.equal(git(remote, ['rev-parse', ref]), second);
  assert.equal(git(remote, ['rev-parse', `${second}^@`]), first);
  assert.equal(git(remote, ['log', '-1', '--format=%B', second]), revision.message);
  assert.equal(git(remote, ['diff', '--name-status', base, second]), 'M\tsrc/a\nA\tsrc/new file');
  assert.equal(git(remote, ['show', `${second}:src/a`]), 'three');
  assert.equal(git(remote, ['rev-parse', 'main']), main);

  const third = await publish(await revise('four\n', second), token);
  assert.equal(git(remote, ['rev-parse', `${third}^@`]), second);
  const log = await pushes();
  assert.equal(log.length, 2);
  assert.ok(log[0].endsWith(` --force-with-lease=${ref}:${first} origin ${second}:${ref}`), log[0]);
  assert.deepEqual(await leftovers(), []);
});

test('a file that the revision no longer changes returns to the base', async (t) => {
  const { remote, base, revision } = await published(t);
  const { patch } = await diffFor({}, { 'src/new file': createFile(Buffer.from('new\n')) });
  const second = await publish({ ...revision, patch }, token);
  assert.equal(git(remote, ['diff', '--name-status', base, second]), 'A\tsrc/new file');
  assert.equal(git(remote, ['show', `${second}:src/a`]), 'one');
});

test('a revision that brings back what is published needs no commit', async (t) => {
  const { remote, base, first, revision, pushes } = await published(t);
  const { patch } = await publication(base);
  assert.equal(await publish({ ...revision, patch }, token), first);
  assert.equal(git(remote, ['rev-parse', ref]), first);
  assert.deepEqual(await pushes(), []);
});

test('a repeated revision is only confirmed, also after the draft was merged', async (t) => {
  const { remote, state, first, revision, pushes } = await published(t);
  await writeFile(join(state, 'lose-push'), '');
  await assert.rejects(publish(revision, token), proves());
  await rm(join(state, 'lose-push'));
  const second = git(remote, ['rev-parse', ref]);
  assert.notEqual(second, first);
  assert.equal(await publish(revision, token), second);

  await writeFile(join(state, 'pull'), JSON.stringify({ ...pull, state: 'MERGED', isDraft: false }));
  assert.equal(await publish(revision, token), second);
  git(remote, ['update-ref', `refs/pull/${pull.number}/head`, second]);
  git(remote, ['update-ref', '-d', ref]);
  await writeFile(join(state, 'lag'), `${second}\n`.repeat(2));
  assert.equal(await publish(revision, token), second);
  assert.deepEqual(branches(remote), ['main']);
  assert.equal((await pushes()).length, 1);
});

test('the work of other people on the branch is left alone', async (t) => {
  const { remote, base, first, revision, pushes } = await published(t);
  const tree = git(remote, ['rev-parse', `${first}^{tree}`]);
  const child = (parent: string, message: string): string =>
    git(remote, ['commit-tree', '-p', parent, '-m', message, tree]);
  const others = [child(first, 'other'), child(first, revision.message), child(base, revision.message), base];
  for (const other of others) {
    git(remote, ['update-ref', ref, other]);
    await assert.rejects(publish(revision, token), proves('collision'));
    assert.equal(git(remote, ['rev-parse', ref]), other);
  }
  assert.deepEqual(await pushes(), []);
});

test('work on top of a revision whose answer was lost is left alone', async (t) => {
  const { remote, state, revision, pushes } = await published(t);
  await writeFile(join(state, 'lose-push'), '');
  await assert.rejects(publish(revision, token), proves());
  await rm(join(state, 'lose-push'));
  const other = git(remote, ['commit-tree', '-p', ref, '-m', revision.message, `${ref}^{tree}`]);
  git(remote, ['update-ref', ref, other]);
  await assert.rejects(publish(revision, token), proves('collision'));
  assert.equal(git(remote, ['rev-parse', ref]), other);
  assert.equal((await pushes()).length, 1);
});

test('a branch that is gone is not created again', async (t) => {
  const { remote, state, first, revision, pushes } = await published(t);
  git(remote, ['update-ref', '-d', ref]);
  await writeFile(join(state, 'lag'), `${first}\n`);
  await assert.rejects(publish(revision, token), proves('unwritten'));
  assert.deepEqual(branches(remote), ['main']);
  assert.deepEqual(await pushes(), []);
});

test('a branch that changes right before the push keeps that change', async (t) => {
  const { remote, state, first, revision, pushes } = await published(t);
  const other = git(remote, ['commit-tree', '-p', first, '-m', 'other', `${first}^{tree}`]);
  await writeFile(join(state, 'race'), `git -C '${remote}' update-ref ${ref} ${other}\n`);
  await assert.rejects(publish(revision, token), proves());
  assert.equal(git(remote, ['rev-parse', ref]), other);

  git(remote, ['update-ref', ref, first]);
  await writeFile(join(state, 'race'), `git -C '${remote}' update-ref -d ${ref}\n`);
  await assert.rejects(publish(revision, token), proves());
  assert.deepEqual(branches(remote), ['main']);
  assert.equal((await pushes()).length, 2);
});

test('nothing is written unless the pull request is still the published draft', async (t) => {
  const { remote, state, first, revision, pushes } = await published(t);
  const changes: Partial<Record<keyof typeof pull, unknown>>[] = [
    { state: 'CLOSED' },
    { state: 'MERGED', isDraft: false },
    { isDraft: false },
    { baseRefName: 'other' },
    { headRefName: 'other' },
    { isCrossRepository: true },
    { number: 8 },
    { headRefOid: 'c'.repeat(40) },
    { headRefOid: '' },
  ];
  for (const change of changes) {
    await writeFile(join(state, 'pull'), JSON.stringify({ ...pull, ...change }));
    await assert.rejects(publish(revision, token), proves('unwritten'), JSON.stringify(change));
  }
  await writeFile(join(state, 'pull'), JSON.stringify(pull));
  const missing = { ...revision, previous: { head: first, number: 8 } };
  await assert.rejects(publish(missing, token), proves('unwritten'));
  await writeFile(join(state, 'name'), 'other/example\n');
  await assert.rejects(publish(revision, token), proves('unwritten'));
  assert.equal(git(remote, ['rev-parse', ref]), first);
  assert.deepEqual(await pushes(), []);
});

test('only an answer of the server makes the failure to add a revision definite', async (t) => {
  const { remote, state, first, revision } = await published(t);
  const denied = `fatal: unable to access 'https://github.com/test/example.git/': The requested URL returned error`;
  const outputs: [string, PublicationRejection | undefined][] = [
    [`${denied}: 403\n`, 'refused'],
    [`${denied}: 502\n`, undefined],
    ['fatal: the remote end hung up unexpectedly\n', undefined],
  ];
  for (const [output, code] of outputs) {
    await writeFile(join(state, 'deny-push'), output);
    await assert.rejects(publish(revision, token), proves(code), output);
    assert.equal(git(remote, ['rev-parse', ref]), first);
  }
  await rm(join(state, 'deny-push'));
  assert.equal(await publish(revision, token), git(remote, ['rev-parse', ref]));
});

test('a revision only counts once the pull request shows it', async (t) => {
  const { remote, state, first, revise, revision, pushes } = await published(t);
  // One look before the push and two after it.
  await writeFile(join(state, 'lag'), `${first}\n`.repeat(3));
  const second = await publish(revision, token);
  assert.equal(git(remote, ['rev-parse', ref]), second);

  const next = await revise('four\n', second);
  await writeFile(join(state, 'lag'), `${second}\n`.repeat(20));
  await assert.rejects(publish(next, token), proves());
  await writeFile(join(state, 'lag'), '');
  assert.equal(await publish(next, token), git(remote, ['rev-parse', ref]));
  assert.equal((await pushes()).length, 2);
});
