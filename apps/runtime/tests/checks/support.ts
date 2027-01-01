import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Request } from '@sacty/contracts/job';
import type { File, Files } from '@sacty/contracts/worktree';
import { createFile, materialize } from '@sacty/system/worktree';

export function textFile(text: string, executable = false): File {
  return createFile(Buffer.from(text), executable);
}

export function shell(script: string): string[] {
  return ['/bin/sh', '-c', script];
}

export function verification(checks: string[][], extra: Partial<Request> = {}): Request {
  return {
    version: 1,
    id: 'b'.repeat(32),
    stage: 'verify',
    timeout_seconds: 15,
    files: { 'source.txt': textFile('fixture') },
    context: { rules: [], skills: {} },
    agent: { provider: '' },
    input: { title: '検証', request: '合成データを検証する', criteria: ['結果を記録する'] },
    checks,
    ...extra,
  };
}

export interface Area {
  root: string;
  dir: string;
  home: string;
}

/** The directories that an execution prepares for one attempt. */
export async function prepareArea(t: TestContext, files: Files): Promise<Area> {
  const root = await mkdtemp(join(tmpdir(), 'sacty-checks-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'source');
  const home = join(root, 'home');
  await materialize(dir, files);
  await mkdir(home, { mode: 0o700 });
  return { root, dir, home };
}

/** A variable of this process that no command may receive. */
export function markEnvironment(t: TestContext): void {
  process.env['SACTY_TEST_MARKER'] = 'private-value';
  t.after(() => {
    delete process.env['SACTY_TEST_MARKER'];
  });
}
