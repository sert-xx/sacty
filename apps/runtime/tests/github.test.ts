import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { createFile } from '@sacty/system/worktree';

import { githubSnapshot } from '../src/github.js';
import { commit, fixture, git, github, head, publication, type Row, token } from './github/support.js';

const files: readonly Row[] = [
  ['100644', 'docs/guide.md', 'guide\n'],
  ['100644', 'src/.env', 'synthetic'],
  ['100644', 'src/a', 'one\n'],
  ['100644', 'src/copy', 'one\n'],
  ['100755', 'src/tool', '#!/bin/sh\n'],
];
const text = (content: string, executable = false) => createFile(Buffer.from(content), executable);

test('a snapshot contains the selected files of exactly the given commit', async (t) => {
  const { remote, calls, leftovers } = await fixture(t);
  const base = commit(remote, 'main', files);
  commit(remote, 'main', [['100644', 'src/a', 'later\n']], base);

  const selected = await githubSnapshot(github, base, ['src'], token);
  assert.deepEqual(selected, {
    commit: base,
    files: { 'src/a': text('one\n'), 'src/copy': text('one\n'), 'src/tool': text('#!/bin/sh\n', true) },
    excluded: 1,
    reserved_dirs: { src: true },
  });
  const whole = await githubSnapshot(github, base, [], '');
  assert.deepEqual(whole.files, { ...selected.files, 'docs/guide.md': text('guide\n') });

  assert.ok((await calls()).every((call) => !call.includes(token)));
  assert.deepEqual(await leftovers(), []);
});

test('a failed snapshot leaves nothing behind', async (t) => {
  const { remote, leftovers } = await fixture(t);
  const base = commit(remote, 'main', files);
  await assert.rejects(githubSnapshot(github, 'c'.repeat(40), [], token), /git fetch/);
  await assert.rejects(githubSnapshot('test/missing', base, [], token), /git fetch/);
  await assert.rejects(githubSnapshot(github, base, ['src/missing'], token), /source_paths/);
  await assert.rejects(githubSnapshot(github, base, [], token, AbortSignal.abort()));
  assert.deepEqual(await leftovers(), []);
});

test('an unsafe target is rejected before any command runs', async (t) => {
  const { remote, calls } = await fixture(t);
  const base = commit(remote, 'main', files);
  for (const repo of ['', 'example', '-x/example', 'test/..', 'test/a/b', 'https://github.com/test/example']) {
    await assert.rejects(githubSnapshot(repo, base, [], token), repo);
  }
  for (const revision of ['', 'main', 'HEAD', base.slice(0, 12), `${base}\n`, '--all']) {
    await assert.rejects(githubSnapshot(github, revision, [], token), revision);
  }
  for (const path of ['../src', '/src', 'src/.env', '']) {
    await assert.rejects(githubSnapshot(github, base, [path], token), path);
  }
  await assert.rejects(githubSnapshot(github, base, [], 'two\nlines'), /認証情報/);
  assert.deepEqual(await calls(), []);
});

function publishInput(input: string) {
  const script = join(import.meta.dirname, 'github', 'stdin.ts');
  return spawnSync(process.execPath, ['--import', 'tsx', script], {
    cwd: import.meta.dirname,
    input,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('an invalid input fails without printing it', async (t) => {
  const { calls } = await fixture(t);
  const { status, stdout, stderr } = publishInput(JSON.stringify({ bootstrap: token, github }));
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /公開の依頼の形式/);
  assert.ok(!stderr.includes(token));
  assert.deepEqual(await calls(), []);
});

// The check of the mounts needs the process information of Linux.
const skip = !existsSync('/proc/self/mountinfo') || existsSync('/auth');

test('a change from the standard input is published', { skip }, async (t) => {
  const { remote } = await fixture(t);
  const approved = await publication(commit(remote, 'main', files));
  const { status, stdout, stderr } = publishInput(JSON.stringify({ ...approved, bootstrap: token }));
  assert.equal(status, 0, stderr);
  assert.equal(stdout, `${git(remote, ['rev-parse', head])}\n`);
});
