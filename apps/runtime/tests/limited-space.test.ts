import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Request } from '@sacty/contracts/job';

import { type Invocation, prepare, SourceIndexError } from '../src/invocation.js';
import { file, sample } from './prompt/requests.js';

const mebibyte = 1024 * 1024;
const limited = {
  skip: process.env.SACTY_TEST_TINY_HOME === '1' ? false : 'requires a dedicated tmpfs of 2 MiB',
};

/** Refuses to fill anything but the small file system that was made for this test. */
async function tinyHome(t: TestContext): Promise<string> {
  const { blocks, bsize } = await statfs(tmpdir());
  assert.ok(blocks * bsize <= 2 * mebibyte, 'the temporary directory is not the dedicated tmpfs');
  const home = await mkdtemp(join(tmpdir(), 'sacty-space-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

function start(home: string, request: Request, size: number): Promise<Invocation> {
  const files = { 'large.txt': file('a'.repeat(size)) };
  return prepare({ ...request, files, discovery: true }, '/workspace', home, '/guide');
}

for (const [reason, size] of [
  ['does not fit', 3 * mebibyte],
  ['leaves too little space', mebibyte],
] as const) {
  test(`an optional copy that ${reason} is given up for the answer`, limited, async (t) => {
    const home = await tinyHome(t);
    const { args, input, last } = await start(home, sample('implement', {}, 'codex'), size);
    assert.ok(!args.join('\n').includes('sacty-runtime'));
    assert.ok(!input.includes('operation=related'));
    assert.ok(!(await readdir(home)).includes('sources.json'));
    await writeFile(last, Buffer.alloc(768 * 1024));
  });
}

test('a consultation keeps its only copy, or reports that there is no space', limited, async (t) => {
  const request = sample('respond', { mode: 'research' }, 'codex');
  const full = await tinyHome(t);
  await assert.rejects(start(full, request, 3 * mebibyte), SourceIndexError);
  assert.ok(!(await readdir(full)).includes('sources.json'));

  const home = await tinyHome(t);
  const { args } = await start(home, request, mebibyte);
  assert.ok(args.join('\n').includes(join(home, 'sources.json')));
  assert.ok((await readdir(home)).includes('sources.json'));
});
