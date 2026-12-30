import { isUtf8 } from 'node:buffer';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Delta, Diff, Entry, Files, Snapshot } from '@sacty/contracts/worktree';

import { ProcessError, run } from '../process.js';
import { apply, checkFiles, deltaPaths, fileData, lookup } from './files.js';
import { LimitError, maxFiles, maxPatch, maxTotal } from './limits.js';
import {
  applySizes,
  isObjectId,
  parseTree,
  readBlobs,
  selectBlobs,
  selectEntries,
  sumStat,
} from './objects.js';
import { validateSourcePaths } from './paths.js';

export interface GitOptions {
  signal?: AbortSignal | undefined;
}

export interface SourceOptions extends GitOptions {
  /** Omit to select the whole tree. An empty list is rejected. */
  sources?: readonly string[] | undefined;
}

export interface CaptureOptions extends SourceOptions {
  /**
   * For a repository that was fetched without file contents. Receives the
   * selected object IDs, one per line, and must make them available locally.
   */
  prefetch?: ((ids: string) => Promise<void>) | undefined;
}

interface CommandOptions extends GitOptions {
  input?: string | Uint8Array;
  maxBytes?: number;
}

/**
 * Ends a local Git command that hangs, for example on a file system that no
 * longer answers. Far more than the largest accepted tree needs on a slow disk.
 * A signal of the caller can end the command earlier.
 */
export const gitTimeoutMs = 10 * 60_000;

const smallOutput = 64 * 1024;
const treeOutput = maxFiles * 900;
const headerOutput = maxFiles * 96;

// Repository hooks, user settings and network access never take part.
const globalArgs = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.quotePath=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.allow=never',
  '--no-pager',
  '--literal-pathspecs',
];

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: 'C',
  };
  for (const name of ['PATH', 'TMPDIR']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

async function git(
  dir: string,
  command: string,
  args: readonly string[],
  { signal, input, maxBytes = smallOutput }: CommandOptions = {},
): Promise<Buffer> {
  const { stdout, code } = await run('git', [...globalArgs, command, ...args], {
    cwd: dir,
    env: environment(),
    maxBytes,
    input,
    signal,
    timeoutMs: gitTimeoutMs,
  });
  if (code !== 0) throw new Error(`git ${command} が失敗しました (${code})`);
  return stdout;
}

async function gitObject(
  dir: string,
  command: string,
  args: readonly string[],
  options?: CommandOptions,
): Promise<string> {
  const id = (await git(dir, command, args, options)).toString('latin1').trim();
  if (!isObjectId(id)) throw new Error('Git のオブジェクトIDが不正です');
  return id;
}

/** Pins a name to the commit it points to now. */
export function resolve(dir: string, ref = 'HEAD', { signal }: GitOptions = {}): Promise<string> {
  const revision = `${ref === '' ? 'HEAD' : ref}^{commit}`;
  return gitObject(dir, 'rev-parse', ['--verify', '--end-of-options', revision], { signal });
}

/**
 * Returns names and object IDs only. No working copy or file content is opened,
 * even for a file that will be excluded from the snapshot.
 */
export async function inventory(
  dir: string,
  commit: string,
  { sources, signal }: SourceOptions = {},
): Promise<Entry[]> {
  validateSourcePaths(sources);
  if (!isObjectId(commit)) throw new Error('調査する Git の版を確認してください');
  const args = ['--full-tree', '-rzl', commit, '--', ...(sources ?? [])];
  const listing = await git(dir, 'ls-tree', args, { signal, maxBytes: treeOutput });
  return selectEntries(parseTree(listing), sources);
}

/** Reads one commit from the object store. The checkout is never consulted. */
export async function capture(
  dir: string,
  ref = 'HEAD',
  { sources, signal, prefetch }: CaptureOptions = {},
): Promise<Snapshot> {
  validateSourcePaths(sources);
  const commit = await resolve(dir, ref, { signal });
  // Asking for sizes would need the contents that a partial fetch left out.
  const format = prefetch === undefined ? '-rzl' : '-rz';
  const args = ['--full-tree', format, commit, '--', ...(sources ?? [])];
  const listing = await git(dir, 'ls-tree', args, { signal, maxBytes: treeOutput });
  const selection = selectBlobs(parseTree(listing), sources);

  let { blobs } = selection;
  let files: Files = {};
  if (blobs.length > 0) {
    const input = blobs.map(({ oid }) => `${oid}\n`).join('');
    if (prefetch !== undefined) {
      await prefetch(input);
      const options = { signal, input, maxBytes: headerOutput };
      blobs = applySizes(blobs, await git(dir, 'cat-file', ['--batch-check'], options));
    }
    const options = { signal, input, maxBytes: maxTotal + headerOutput };
    files = readBlobs(blobs, await git(dir, 'cat-file', ['--batch'], options));
  }
  checkFiles(files);
  const snapshot: Snapshot = { commit, files, excluded: selection.excluded };
  if (Object.keys(selection.reserved).length > 0) snapshot.reserved_dirs = selection.reserved;
  return snapshot;
}

/**
 * Produces a patch and proves that it turns `base` into the changed files. An
 * empty bare repository is used, so neither attributes controlled by a checkout
 * nor commands run by a worker can influence the result.
 */
export async function diffFor(base: Files, delta: Delta, { signal }: GitOptions = {}): Promise<Diff> {
  const paths = deltaPaths(delta);
  if (paths.length === 0) return { patch: '', paths, added: 0, deleted: 0 };
  const after = apply(base, delta);
  const dir = await mkdtemp(join(tmpdir(), 'sacty-diff-'));
  try {
    const init = ['--bare', '-q', '--template=', '--initial-branch=main'];
    await git(dir, 'init', init, { signal });
    const oldTree = await writeTree(dir, base, paths, signal);
    const newTree = await writeTree(dir, after, paths, signal);
    const patch = await readPatch(dir, oldTree, newTree, signal);
    const range = ['--no-commit-id', '--no-renames', '-r', '--numstat', '-z', oldTree, newTree];
    const statistics = await git(dir, 'diff-tree', range, { signal, maxBytes: treeOutput * 2 });
    if (patch !== '') await verifyPatch(dir, oldTree, newTree, patch, signal);
    return { patch, paths, ...sumStat(statistics) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Only generated names reach the disk. The real paths go into the NUL-separated
// index and are never checked out.
async function writeTree(
  dir: string,
  files: Files,
  paths: readonly string[],
  signal: AbortSignal | undefined,
): Promise<string> {
  await git(dir, 'read-tree', ['--empty'], { signal });
  const present: { path: string; mode: string }[] = [];
  for (const path of paths) {
    const file = lookup(files, path);
    if (file === undefined) continue;
    const data = fileData(file);
    if (!isUtf8(data) || data.includes(0)) {
      throw new Error(`バイナリの変更は未対応です (${path})`);
    }
    signal?.throwIfAborted();
    await writeFile(join(dir, `blob-${present.length}`), data, { mode: 0o600 });
    present.push({ path, mode: file.executable === true ? '100755' : '100644' });
  }
  if (present.length > 0) {
    const names = present.map((_, i) => `blob-${i}\n`).join('');
    const hashing = { signal, input: names, maxBytes: headerOutput };
    const output = await git(dir, 'hash-object', ['--no-filters', '-w', '--stdin-paths'], hashing);
    const ids = output.toString('latin1').split('\n');
    if (ids.pop() !== '' || ids.length !== present.length || !ids.every(isObjectId)) {
      throw new Error('差分用の Git オブジェクトが一致しません');
    }
    const index = present.map(({ path, mode }, i) => `${mode} ${ids[i]}\t${path}\0`).join('');
    await git(dir, 'update-index', ['-z', '--index-info'], { signal, input: index });
  }
  return gitObject(dir, 'write-tree', [], { signal });
}

async function readPatch(
  dir: string,
  oldTree: string,
  newTree: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const args = [
    '--no-commit-id',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--full-index',
    '-r',
    '-p',
    '--binary',
    oldTree,
    newTree,
  ];
  try {
    return (await git(dir, 'diff-tree', args, { signal, maxBytes: maxPatch })).toString();
  } catch (error) {
    if (error instanceof ProcessError && error.reason === 'output_limit') {
      throw new LimitError('patch');
    }
    throw error;
  }
}

async function verifyPatch(
  dir: string,
  oldTree: string,
  newTree: string,
  patch: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  await git(dir, 'read-tree', [oldTree], { signal });
  await git(dir, 'apply', ['--cached', '--whitespace=nowarn', '-'], { signal, input: patch });
  if ((await gitObject(dir, 'write-tree', [], { signal })) !== newTree) {
    throw new Error('検査した差分と成果が一致しません');
  }
}
