import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { run, watchChildren } from '../../src/process.js';
import { ended, parseStat, trackChildren } from '../../src/process/children.js';
import { readPid } from './support.js';

interface Listed {
  parent: number;
  name?: string;
  state?: string;
  threads?: number;
  start?: number;
}

function line(pid: number, { parent, name = 'sh', state = 'S', threads = 1, start = pid }: Listed): string {
  const unused = Array.from({ length: 15 }, () => 0);
  return `${[pid, `(${name})`, state, parent, ...unused, threads, 0, start, 0, 0].join(' ')}\n`;
}

async function add(root: string, pid: number, listed: Listed): Promise<void> {
  await mkdir(join(root, String(pid)), { recursive: true });
  await writeFile(join(root, String(pid), 'stat'), line(pid, listed));
}

/** An init process with the runtime below it, as listed before the first command. */
async function container(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'sacty-proc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'sys'));
  await add(root, 1, { parent: 0 });
  await add(root, 7, { parent: 1, name: 'node' });
  return root;
}

test('reads a name with spaces and parentheses', () => {
  const stat = parseStat(line(30, { parent: 1, name: 'a) Z 0 (b', threads: 2, start: 99 }));
  assert.deepEqual(stat, { state: 'S', parent: 1, threads: 2, start: '99' });
  assert.throws(() => parseStat('30 (sh) S 1'));
});

test('a process has ended only with its last thread', () => {
  assert.equal(ended(parseStat(line(30, { parent: 1, state: 'Z' }))), true);
  assert.equal(ended(parseStat(line(30, { parent: 1, state: 'Z', threads: 2 }))), false);
  assert.equal(ended(parseStat(line(30, { parent: 1, state: 'D' }))), false);
});

test('nothing but the initial processes counts as ended', async (t) => {
  const childrenEnded = await trackChildren(await container(t));
  assert.equal(await childrenEnded(), true);
});

test('finds an orphan, also below another one', async (t) => {
  const root = await container(t);
  const childrenEnded = await trackChildren(root);
  await add(root, 30, { parent: 1 });
  assert.equal(await childrenEnded(), false);
  await add(root, 30, { parent: 1, state: 'Z' });
  assert.equal(await childrenEnded(), true);
  await add(root, 31, { parent: 30 });
  assert.equal(await childrenEnded(), false);
});

test('finds a new process that reuses an initial number', async (t) => {
  const root = await container(t);
  await add(root, 20, { parent: 1, start: 20 });
  const childrenEnded = await trackChildren(root);
  await add(root, 20, { parent: 1, start: 500 });
  assert.equal(await childrenEnded(), false);
});

test('ignores a client that was executed into the container', async (t) => {
  const root = await container(t);
  const childrenEnded = await trackChildren(root);
  await add(root, 40, { parent: 0 });
  await add(root, 41, { parent: 40 });
  assert.equal(await childrenEnded(), true);
});

test('waits a moment for a process that is about to end', async (t) => {
  const root = await container(t);
  const childrenEnded = await trackChildren(root);
  await add(root, 30, { parent: 1 });
  const result = childrenEnded();
  setTimeout(() => void rm(join(root, '30'), { recursive: true }), 60);
  assert.equal(await result, true);
});

test('an unreadable list never counts as ended', async (t) => {
  const root = await container(t);
  const childrenEnded = await trackChildren(root);
  await writeFile(join(root, '7', 'stat'), 'broken');
  assert.equal(await childrenEnded(), false);
  await rm(root, { recursive: true });
  assert.equal(await childrenEnded(), false);
  await assert.rejects(trackChildren(root));
});

test('is refused where it cannot work', { skip: process.platform === 'linux' }, async () => {
  await assert.rejects(watchChildren(), /Linux/);
});

test('finds a real process in another session', { skip: process.platform !== 'linux' }, async () => {
  const childrenEnded = await watchChildren();
  const script = 'setsid sleep 30 >/dev/null 2>&1 & echo $!; sleep 0.3';
  const { stdout } = await run('sh', ['-c', script]);
  const pid = readPid(stdout);
  try {
    assert.equal(await childrenEnded(), false);
  } finally {
    process.kill(pid, 'SIGKILL');
  }
});
