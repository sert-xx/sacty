import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Delta, Files } from '@sacty/contracts/worktree';

import { ProcessError } from '../../src/process.js';
import {
  capture,
  collect,
  createFile,
  diffFor,
  fileData,
  gitTimeoutMs,
  inventory,
  limitMessage,
  materialize,
  maxFile,
  maxPatch,
  resolve,
} from '../../src/worktree.js';
import { gone, readPid } from '../process/support.js';
import { blob, commit, git, repository, tempDir, text } from './support.js';

test('a snapshot comes from the commit and never from the checkout', async (t) => {
  const dir = await repository(t);
  const source = blob(dir, 'one\ntwo\n');
  const secret = blob(dir, 'synthetic');
  commit(dir, [
    ['100644', source, 'src/日本語 a.md'],
    ['100755', source, 'src/tool'],
    ['100644', secret, 'config/.env.example'],
    ['100644', secret, 'TLS/server.pem'],
    ['120000', secret, '.ssh/id_rsa'],
    ['100644', secret, 'app/.sacty/session'],
    ['100644', secret, '.kouba/instructions/common.md'],
    ['100644', secret, '.sacty-v2/state'],
  ]);
  await writeFile(join(dir, 'untracked'), 'other');

  const snapshot = await capture(dir);
  assert.equal(snapshot.commit, git(dir, ['rev-parse', 'HEAD']));
  assert.deepEqual(snapshot.files, {
    'src/日本語 a.md': text('one\ntwo\n'),
    'src/tool': text('one\ntwo\n', true),
  });
  assert.equal(snapshot.excluded, 6);
  assert.deepEqual(snapshot.reserved_dirs, { config: true, tls: true, app: true });

  const listed = await inventory(dir, snapshot.commit);
  assert.deepEqual(listed, [
    { path: 'src/tool', oid: source, size: 8 },
    { path: 'src/日本語 a.md', oid: source, size: 8 },
  ]);
  await assert.rejects(inventory(dir, 'HEAD'));
});

test('sources are selected before any content is read', async (t) => {
  const dir = await repository(t);
  const small = blob(dir, 'selected');
  const large = blob(dir, Buffer.alloc(maxFile + 1));
  commit(dir, [
    ['100644', small, 'apps/web/[id].js'],
    ['100644', small, 'apps/web/i.js'],
    ['100644', small, 'apps/website/other.js'],
    ['100644', small, 'hidden/.env.fixture'],
    ['100644', large, 'docs/oversized'],
    ['120000', small, 'links/unrelated'],
  ]);
  const rejected = [
    undefined,
    [],
    ['apps/web', 'missing'],
    ['hidden'],
    ['docs'],
    ['links'],
    ['../apps'],
    ['.env'],
    ['apps/web', 'apps/web'],
    ['*'],
  ];
  for (const sources of rejected) {
    await assert.rejects(capture(dir, 'HEAD', { sources }), JSON.stringify(sources));
  }
  await assert.rejects(capture(dir, 'HEAD', { sources: ['docs'] }), (error: unknown) => {
    const message = limitMessage(error);
    return message.includes('4 MiB') && !String(error).includes('oversized');
  });

  const web = await capture(dir, 'HEAD', { sources: ['apps/web'] });
  assert.deepEqual(Object.keys(web.files).sort(), ['apps/web/[id].js', 'apps/web/i.js']);
  const one = await capture(dir, 'HEAD', { sources: ['apps/web/[id].js'] });
  assert.deepEqual(Object.keys(one.files), ['apps/web/[id].js']);
});

test('a partial repository is asked only for the selected contents', async (t) => {
  const dir = await repository(t);
  const wanted = blob(dir, 'wanted');
  const secret = blob(dir, 'synthetic');
  commit(dir, [
    ['100644', wanted, 'src/a'],
    ['100644', secret, 'src/.env'],
  ]);
  const requests: string[] = [];
  const prefetch = (ids: string) => {
    requests.push(ids);
    return Promise.resolve();
  };
  const partial = await capture(dir, 'HEAD', { prefetch });
  assert.deepEqual(requests, [`${wanted}\n`]);
  assert.deepEqual(partial, await capture(dir));
});

test('revisions cannot be options and cancellation is respected', async (t) => {
  const dir = await repository(t);
  commit(dir, [['100644', blob(dir, 'x'), 'a']]);
  await assert.rejects(resolve(dir, '--help'));
  await assert.rejects(resolve(dir, 'missing'));
  await assert.rejects(resolve(dir, 'HEAD', { signal: AbortSignal.abort() }));
});

test('a Git command that hangs is stopped without a signal of the caller', async (t) => {
  const bin = await tempDir(t);
  const started = join(bin, 'started');
  // It ends by itself, so that a missing limit fails this test instead of blocking it.
  const script = `#!/bin/sh\necho $$ >'${started}'\nexec sleep 30\n`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  const path = process.env['PATH'] ?? '';
  process.env['PATH'] = `${bin}:${path}`;
  t.after(() => {
    process.env['PATH'] = path;
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stopped = assert.rejects(
    diffFor({}, { a: text('one\n') }),
    (error: unknown) => error instanceof ProcessError && error.reason === 'timeout',
  );
  let output = '';
  for (let i = 0; i < 500 && !output.endsWith('\n'); i++) {
    await sleep(20);
    output = await readFile(started, 'utf8').catch(() => '');
  }
  const pid = readPid(output);
  t.mock.timers.tick(gitTimeoutMs);
  await stopped;
  assert.equal(await gone(pid), true);
});

test('a patch reproduces the change without touching the checkout', async (t) => {
  const dir = await repository(t);
  await writeFile(join(dir, 'a.txt'), 'no newline');
  const base: Files = {
    'a.txt': text('no newline'),
    'drop/n.txt': text('old\n', true),
    tool: text('#!/bin/sh\n'),
    '日本語 a.md': text('one\ntwo\n'),
  };
  commit(
    dir,
    Object.entries(base).map(([path, file]) => [
      file.executable ? '100755' : '100644',
      blob(dir, fileData(file)),
      path,
    ]),
  );
  const delta: Delta = {
    'a.txt': text('modified'),
    'drop/n.txt': null,
    tool: text('#!/bin/sh\n', true),
    '日本語 a.md': text('one\nthree\n'),
    'new file': text('add\n', true),
  };
  const diff = await diffFor(base, delta);
  assert.deepEqual(diff.paths, ['a.txt', 'drop/n.txt', 'new file', 'tool', '日本語 a.md']);
  assert.deepEqual([diff.added, diff.deleted], [3, 3]);
  assert.match(diff.patch, /new mode 100755/);
  assert.match(diff.patch, /No newline/);

  git(dir, ['apply', '--cached', '-'], diff.patch);
  assert.equal(git(dir, ['show', ':日本語 a.md']), 'one\nthree');
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'no newline');
});

test('a change that cannot be split reaches the repository complete', async (t) => {
  const count = 324;
  const version = (key: string): Files =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `locales/${String(i).padStart(3, '0')}/文字列 a.json`,
        text(`{"${key}":${i}}\n`),
      ]),
    );
  const before = version('a');
  const after = version('b');
  const parent = await tempDir(t);
  const dir = join(parent, 'repo');
  await materialize(dir, before);
  git(dir, ['init', '-q', '--initial-branch=main', '--template=']);
  git(dir, ['add', '--', 'locales']);
  git(dir, ['commit', '-qm', 'before']);
  const { files: base } = await capture(dir);
  assert.deepEqual(base, before);

  const work = join(parent, 'work');
  await materialize(work, after);
  const diff = await diffFor(base, await collect(work, base));
  assert.deepEqual(diff.paths, Object.keys(after).sort());
  assert.deepEqual([diff.added, diff.deleted], [count, count]);

  git(dir, ['apply', '--cached', '-'], diff.patch);
  git(dir, ['commit', '-qm', 'after']);
  assert.deepEqual((await capture(dir)).files, after);
});

test("a checkout's attributes do not affect a patch", async () => {
  const base: Files = { '.gitattributes': text('* binary\n'), a: text('one\n') };
  const delta: Delta = { '.gitattributes': text('* -diff\n'), a: text('two\n') };
  const diff = await diffFor(base, delta);
  assert.deepEqual([diff.added, diff.deleted], [2, 2]);
});

test('empty, unchanged and binary changes are told apart', async () => {
  const none = { patch: '', paths: [], added: 0, deleted: 0 };
  assert.deepEqual(await diffFor({}, {}), none);
  const file = text('same');
  assert.deepEqual(await diffFor({ a: file }, { a: file }), { ...none, paths: ['a'] });
  for (const bytes of [Buffer.from([0, 1]), Buffer.from([0xff])]) {
    await assert.rejects(diffFor({}, { bin: createFile(bytes) }), /バイナリ/);
  }
});

test('the patch limit counts bytes, not lines', async () => {
  const lines = await diffFor({}, { 'src/keys.txt': text('small\n'.repeat(22_000)) });
  assert.equal(lines.added, 22_000);
  await assert.rejects(diffFor({}, { 'src/long.txt': text('z'.repeat(maxPatch)) }), (error: unknown) =>
    limitMessage(error).includes('2 MiB'),
  );
});

test('a commit without files is an empty snapshot', async (t) => {
  const dir = await repository(t);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'empty']);
  const snapshot = await capture(dir);
  assert.deepEqual(snapshot.files, {});
  assert.equal(snapshot.reserved_dirs, undefined);
  await assert.rejects(capture(await tempDir(t)));
});
