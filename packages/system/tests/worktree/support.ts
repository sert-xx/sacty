import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { File } from '@sacty/contracts/worktree';

import { createFile } from '../../src/worktree.js';

// A synchronous call blocks the timers of the test, so it needs a limit of its own.
const gitTimeoutMs = 60_000;

const gitSettings = [
  'user.name=Test',
  'user.email=test@example.invalid',
  'commit.gpgSign=false',
  // A commit may otherwise leave a detached process that still writes to the
  // object store while the test removes the repository.
  'maintenance.auto=false',
].flatMap((setting) => ['-c', setting]);

export function text(content: string, executable = false): File {
  return createFile(Buffer.from(content), executable);
}

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sacty-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A file is complete before the command starts and always has an end. Feeding a
 * pipe instead depends on being told each time that it has room again.
 */
function openInput(input: string | Uint8Array): number {
  const dir = mkdtempSync(join(tmpdir(), 'sacty-input-'));
  try {
    const path = join(dir, 'input');
    writeFileSync(path, input);
    return openSync(path, 'r');
  } finally {
    // The open descriptor does not need the name.
    rmSync(dir, { recursive: true, force: true });
  }
}

export function git(dir: string, args: readonly string[], input: string | Uint8Array = ''): string {
  const stdin = input.length === 0 ? 'ignore' : openInput(input);
  try {
    const output = execFileSync('git', [...gitSettings, ...args], {
      cwd: dir,
      env: {
        PATH: process.env['PATH'],
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        LC_ALL: 'C',
      },
      stdio: [stdin, 'pipe', 'pipe'],
      timeout: gitTimeoutMs,
      killSignal: 'SIGKILL',
    });
    return output.toString().trim();
  } finally {
    if (typeof stdin === 'number') closeSync(stdin);
  }
}

export async function repository(t: TestContext): Promise<string> {
  const dir = await tempDir(t);
  git(dir, ['init', '-q', '--initial-branch=main', '--template=']);
  return dir;
}

/** Commits index entries directly. Protected names never become real files. */
export function commit(
  dir: string,
  entries: readonly (readonly [mode: string, oid: string, path: string])[],
): void {
  const index = entries.map(([mode, oid, path]) => `${mode} ${oid}\t${path}\0`).join('');
  git(dir, ['update-index', '-z', '--index-info'], index);
  git(dir, ['commit', '-qm', 'fixture']);
}

export function blob(dir: string, content: string | Uint8Array): string {
  return git(dir, ['hash-object', '-w', '--stdin'], content);
}
