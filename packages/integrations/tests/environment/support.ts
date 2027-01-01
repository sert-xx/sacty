import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Environment, Project } from '@sacty/contracts/config';

import { inspectProject } from '../../src/environment.js';
import type { RemoteSource, SurveyedProject } from '../../src/environment.js';

export function project(fields: Partial<Project>): Project {
  return { path: '', branch: 'main', checks: [], max_files: 0, max_lines: 0, ...fields };
}

/** A repository that only exists here. It records every call. */
export function remoteFiles(files: Record<string, string>): { remote: RemoteSource; calls: string[] } {
  const calls: string[] = [];
  const remote: RemoteSource = {
    inventory: (repository, version) => {
      calls.push(`list ${repository} ${version}`);
      const entries = Object.entries(files).map(([path, text]) => ({
        path,
        oid: 'b'.repeat(40),
        size: Buffer.byteLength(text),
      }));
      return Promise.resolve(entries);
    },
    manifestFile: (repository, { path }) => {
      calls.push(`read ${repository} ${path}`);
      return Promise.resolve(Buffer.from(files[path] ?? ''));
    },
  };
  return { remote, calls };
}

export function git(dir: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const env = { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const output = execFileSync('git', [...identity, ...args], { cwd: dir, env });
  return output.toString().trim();
}

export async function repository(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '--initial-branch=main', '--template=');
  return dir;
}

/** Commits the files to a real repository and returns a survey of any part of it. */
export async function commitFiles(
  t: TestContext,
  files: Record<string, string>,
): Promise<(fields: Partial<Project>, environments?: Record<string, Environment>) => Promise<SurveyedProject>> {
  const dir = await repository(t);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  git(dir, 'add', '--all');
  git(dir, 'commit', '-qm', 'fixture');
  const commit = git(dir, 'rev-parse', 'HEAD');
  return (fields, environments) => inspectProject(project({ path: dir, ...fields }), commit, environments);
}
