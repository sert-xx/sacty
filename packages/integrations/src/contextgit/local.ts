import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run } from '@sacty/system/process';
import { gitTimeoutMs, resolve } from '@sacty/system/worktree';

import { objectId } from './api.js';
import { ContextGitError, expecting } from './error.js';
import type { ContextRepository, ContextUpdate, TreeEntry } from './repository.js';

interface GitOptions {
  signal?: AbortSignal | undefined;
  input?: string;
  maxBytes?: number;
  env?: NodeJS.ProcessEnv;
}

const maxListing = 4 * 1024 * 1024;
const rowPattern = /^([0-7]{6}) ([a-z]+) ([a-f0-9]{40}) +(-|[0-9]+)\t(.+)$/s;

// Repository hooks, user settings and network access never take part.
const globalArgs = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'protocol.allow=never',
  '--no-pager',
  '--literal-pathspecs',
];

const identity: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: 'Sacty v2',
  GIT_AUTHOR_EMAIL: 'sacty-v2@example.invalid',
  GIT_COMMITTER_NAME: 'Sacty v2',
  GIT_COMMITTER_EMAIL: 'sacty-v2@example.invalid',
};

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
  for (const name of ['PATH', 'TMPDIR']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

async function git(dir: string, args: readonly string[], options: GitOptions = {}): Promise<Buffer> {
  const { signal, input, maxBytes = 4096, env } = options;
  const { stdout, code } = await run('git', [...globalArgs, ...args], {
    cwd: dir,
    env: { ...environment(), ...env },
    input,
    maxBytes,
    signal,
    timeoutMs: gitTimeoutMs,
  });
  if (code !== 0) throw new Error('git が失敗しました');
  return stdout;
}

export function localRepository(dir: string): ContextRepository {
  return {
    resolve: (ref, signal) => resolve(dir, ref, { signal }),
    async list(commit, directory, signal) {
      const prefix = directory === undefined ? '' : `${directory}/`;
      const args = ['ls-tree', '--full-tree', '-rzl', commit, '--', ...(prefix === '' ? [] : [prefix])];
      const listing = (await git(dir, args, { signal, maxBytes: maxListing })).toString();
      return listing
        .split('\0')
        .filter((row) => row !== '')
        .map((row) => parseRow(row, prefix));
    },
    read: ({ oid, size }, signal) => git(dir, ['cat-file', 'blob', oid], { signal, maxBytes: size }),
  };
}

function parseRow(row: string, prefix: string): TreeEntry {
  const match = rowPattern.exec(row);
  if (match === null) throw new Error('Git の一覧を解釈できません');
  const [, mode, type, oid, size, path] = match;
  if (!path.startsWith(prefix)) throw new Error('指定外のファイルが Git の一覧に含まれています');
  return { mode, type, oid, size: size === '-' ? Number.NaN : Number(size), path: path.slice(prefix.length) };
}

/**
 * Commits to a bare repository without a checkout or a shared index. The new
 * commit becomes visible in one step, and only if the branch has not moved.
 */
export async function saveLocal(dir: string, update: ContextUpdate, signal?: AbortSignal): Promise<string> {
  const { ref, base, path, text, title } = update;
  // Moving the branch of a checkout would make its files look changed.
  const bare = await expecting('write', () => git(dir, ['rev-parse', '--is-bare-repository'], { signal }));
  if (bare.toString().trim() !== 'true') throw new ContextGitError('policy');

  const temporary = await mkdtemp(join(tmpdir(), 'sacty-context-'));
  try {
    const env = { ...identity, GIT_INDEX_FILE: join(temporary, 'index') };
    const write = async (args: readonly string[], input?: string): Promise<string> =>
      objectId((await git(dir, args, { signal, env, input })).toString().trim());
    const commit = await expecting('write', async () => {
      await git(dir, ['read-tree', base], { signal, env });
      const blob = await write(['hash-object', '-w', '--no-filters', '--stdin'], text);
      await git(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { signal, env });
      const tree = await write(['write-tree']);
      return write(['commit-tree', tree, '-p', base, '-m', title]);
    });
    await expecting('conflict', () => git(dir, ['update-ref', ref, commit, base], { signal, env }));
    return commit;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
