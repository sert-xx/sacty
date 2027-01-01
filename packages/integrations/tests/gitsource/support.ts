import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { GitSourceError, withGitSources } from '../../src/gitsource.js';
import type { GitSourceFailure, GitSourceOptions, GitSources } from '../../src/gitsource.js';

/** The content is the text of a file, the target of a link or the commit of a submodule. */
export type Row = readonly [mode: string, path: string, content: string | Uint8Array];

/** What Git contains instead of a file that is kept in Git LFS. */
export const lfsPointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'1a'.repeat(32)}\nsize 12345\n`;

export function failsWith(code: GitSourceFailure, text = ''): (error: unknown) => boolean {
  return (error) => error instanceof GitSourceError && error.code === code && error.message.includes(text);
}

export function git(dir: string, args: readonly string[], input: string | Uint8Array = ''): string {
  const settings = ['user.name=Test', 'user.email=test@example.invalid', 'commit.gpgSign=false'];
  const output = execFileSync('git', [...settings.flatMap((setting) => ['-c', setting]), ...args], {
    cwd: dir,
    input,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return output.toString().trim();
}

/** Moves a branch to a commit with exactly these files, without a working tree. */
export function commit(dir: string, rows: readonly Row[], branch = 'main'): string {
  const index = rows.map(([mode, path, content]) => {
    const oid = mode === '160000' ? String(content) : git(dir, ['hash-object', '-w', '--stdin'], content);
    return `${mode} ${oid}\t${path}\0`;
  });
  git(dir, ['read-tree', '--empty']);
  git(dir, ['update-index', '-z', '--index-info'], index.join(''));
  const head = git(dir, ['commit-tree', git(dir, ['write-tree']), '-m', 'fixture']);
  git(dir, ['update-ref', `refs/heads/${branch}`, head]);
  return head;
}

export async function temporary(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sacty-gitsource-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Changes a variable of this process for one test. */
export function setVariable(t: TestContext, name: string, value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

export interface Server {
  /** Creates an empty bare repository that is served as git@<any host>:<name>. */
  create: (name: string, branch?: string) => Promise<string>;
  /** One line for each connection, with the arguments of ssh and two variables. */
  connections: () => Promise<string[]>;
  /** What is left of the temporary directories of the reader. */
  leftovers: () => Promise<string[]>;
}

/** Replaces ssh by a script that runs the requested command on this host. */
export async function serve(t: TestContext): Promise<Server> {
  const root = await temporary(t);
  const [bin, served, work] = ['bin', 'served', 'work'].map((name) => join(root, name));
  for (const dir of [bin, served, work]) await mkdir(dir);
  const log = join(root, 'connections');
  await writeFile(log, '');
  const script = `#!/bin/sh
printf '%s HOME=%s AGENT=%s\\n' "$*" "$HOME" "$SSH_AUTH_SOCK" >>'${log}'
cd '${served}' || exit 1
for command; do :; done
exec sh -c "git \${command#git-}"
`;
  await writeFile(join(bin, 'ssh'), script, { mode: 0o755 });
  setVariable(t, 'PATH', `${bin}:${process.env.PATH ?? ''}`);
  setVariable(t, 'SSH_AUTH_SOCK', join(root, 'agent'));
  setVariable(t, 'TMPDIR', work);
  return {
    async create(name, branch = 'main') {
      const dir = join(served, name);
      await mkdir(dir, { recursive: true });
      git(dir, ['init', '-q', '--bare', '--template=', `--initial-branch=${branch}`]);
      git(dir, ['config', 'uploadpack.allowFilter', 'true']);
      return dir;
    },
    async connections() {
      return (await readFile(log, 'utf8')).split('\n').filter((line) => line !== '');
    },
    leftovers: () => readdir(work),
  };
}

/** Permits every URL and has no secrets, unless the test says otherwise. */
export function session<T>(
  use: (sources: GitSources) => Promise<T>,
  options: Partial<GitSourceOptions> = {},
): Promise<T> {
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  return withGitSources({ allows: () => true, secrets, ...options }, use);
}
