import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Files } from '@sacty/contracts/worktree';

import {
  collect,
  limitMessage,
  materialize,
  maxFile,
  openRoot,
  readRegular,
  recover,
  unchanged,
} from '../../src/worktree.js';
import { tempDir, text } from './support.js';

const base: Files = {
  'src/日本語 a.md': text('one\n'),
  'src/tool': text('#!/bin/sh\n', true),
  'node_modules/kept/index.js': text('kept'),
  empty: text(''),
};

test('files survive a round trip and edits become a delta', async (t) => {
  const dir = join(await tempDir(t), 'work');
  await materialize(dir, base);
  assert.deepEqual(await collect(dir, base), {});

  await writeFile(join(dir, 'src/日本語 a.md'), 'two\n');
  await chmod(join(dir, 'src/tool'), 0o600);
  await rm(join(dir, 'empty'));
  await mkdir(join(dir, 'new'));
  await writeFile(join(dir, 'new/file'), 'added');
  await writeFile(join(dir, 'node_modules/kept/generated.js'), 'ignored');
  assert.deepEqual(await collect(dir, base), {
    'src/日本語 a.md': text('two\n'),
    'src/tool': text('#!/bin/sh\n'),
    'new/file': text('added'),
    empty: null,
  });
});

test('an existing destination is never overwritten', async (t) => {
  const parent = await tempDir(t);
  const dir = join(parent, 'work');
  await mkdir(dir);
  await writeFile(join(dir, 'mine'), 'edited');
  await assert.rejects(materialize(dir, base));
  await symlink(dir, join(parent, 'alias'));
  await assert.rejects(materialize(join(parent, 'alias'), base));
  assert.deepEqual(await readdir(dir), ['mine']);
  assert.deepEqual((await readdir(parent)).sort(), ['alias', 'work']);
});

test('recovery creates a missing directory and preserves an edited one', async (t) => {
  const dir = join(await tempDir(t), 'work');
  assert.deepEqual(await recover(dir, base), {});
  await writeFile(join(dir, 'empty'), 'in progress');
  assert.deepEqual(await recover(dir, base), { empty: text('in progress') });
  assert.equal(await readFile(join(dir, 'empty'), 'utf8'), 'in progress');
});

test('links and protected files in a result are rejected', async (t) => {
  const parent = await tempDir(t);
  const outside = join(parent, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'file'), 'private');

  const cases: Record<string, (dir: string) => Promise<void>> = {
    link: (dir) => symlink(join(outside, 'file'), join(dir, 'a')),
    'directory link': (dir) => symlink(outside, join(dir, 'a')),
    'generated directory link': (dir) => symlink(outside, join(dir, 'node_modules')),
    'hard link': (dir) => link(join(outside, 'file'), join(dir, 'a')),
    protected: (dir) => writeFile(join(dir, '.env'), 'synthetic'),
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const dir = join(parent, name);
    await mkdir(dir);
    await prepare(dir);
    await assert.rejects(collect(dir, {}), name);
  }
  await symlink(outside, join(parent, 'replaced'));
  await assert.rejects(collect(join(parent, 'replaced'), {}));
});

test('a new file in an excluded folder is an error and never dropped', async (t) => {
  const parent = await tempDir(t);
  for (const [i, folder] of ['.sacty', '.sacty-v2', '.kouba', 'src/.kouba'].entries()) {
    const dir = join(parent, `work-${i}`);
    await materialize(dir, base);
    await mkdir(join(dir, folder));
    await writeFile(join(dir, folder, 'new.md'), 'added');
    await assert.rejects(collect(dir, base), /保護対象/, folder);
    await assert.rejects(recover(dir, base), /保護対象/, folder);
  }
});

test('a directory replaced by a link after opening is not followed', async (t) => {
  const parent = await tempDir(t);
  const dir = join(parent, 'root');
  await mkdir(join(dir, 'sub'), { recursive: true });
  await mkdir(join(parent, 'outside'));
  await writeFile(join(dir, 'sub/file'), 'inside');
  await writeFile(join(parent, 'outside/file'), 'private');
  const root = await openRoot(dir);
  t.after(() => root.close());
  const sub = await root.directory('sub');
  t.after(() => sub.close());
  await rename(join(dir, 'sub'), join(dir, 'moved'));
  await symlink(join(parent, 'outside'), join(dir, 'sub'));

  await assert.rejects(readRegular(root, 'sub/file', 64));
  // An open directory is either still the original or refuses to be read.
  const content = await sub.readFile('file', 64).then(
    ({ data }) => data.toString(),
    () => 'refused',
  );
  assert.ok(['inside', 'refused'].includes(content), content);
});

test('reading is bounded and never waits for a pipe', { timeout: 10_000 }, async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, 'file'), '12345');
  execFileSync('mkfifo', [join(dir, 'pipe')]);
  const root = await openRoot(dir);
  t.after(() => root.close());
  assert.equal((await readRegular(root, 'file', 5)).data.toString(), '12345');
  await assert.rejects(readRegular(root, 'file', 4));
  await assert.rejects(readRegular(root, 'pipe', 64));
  await assert.rejects(readRegular(root, '../file', 64));
  await assert.rejects(readRegular(root, '.env', 64), /読み取れないファイル名/);
});

test('the operator can read settings through a linked folder', async (t) => {
  const parent = await tempDir(t);
  await mkdir(join(parent, '.sacty'));
  await writeFile(join(parent, '.sacty/config.yaml'), 'synthetic');
  await symlink(join(parent, '.sacty'), join(parent, 'settings'));
  const root = await openRoot(join(parent, 'settings'));
  t.after(() => root.close());
  assert.equal((await readRegular(root, 'config.yaml', 64)).data.toString(), 'synthetic');
  await assert.rejects(collect(parent, {}));
});

test('an oversized result has a safe diagnostic', async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, 'private-name'), '');
  await truncate(join(dir, 'private-name'), maxFile + 1);
  await assert.rejects(collect(dir, {}), (error: unknown) => {
    const message = limitMessage(error);
    return message.includes('4 MiB') && !message.includes('private');
  });
});

test('build output is allowed but accepted files must not change', async (t) => {
  const dir = join(await tempDir(t), 'work');
  await materialize(dir, base);
  await writeFile(join(dir, 'output'), 'built');
  assert.equal(await unchanged(dir, base), true);
  await writeFile(join(dir, 'node_modules/kept/index.js'), 'changed');
  assert.equal(await unchanged(dir, base), false);
  await writeFile(join(dir, 'node_modules/kept/index.js'), 'kept');
  await chmod(join(dir, 'src/tool'), 0o600);
  assert.equal(await unchanged(dir, base), false);
  assert.equal(await unchanged(join(dir, 'missing'), base), false);
});
