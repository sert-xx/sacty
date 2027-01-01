import type { Dirent } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { Directory } from '@sacty/system/worktree/filesystem';
import type { RegularFile } from '@sacty/system/worktree/filesystem';
import { within } from '@sacty/system/worktree/paths';

import { offlineEnvironment, runGit } from './client.js';
import { GitSourceError } from './error.js';
import { checkPointers, joinPath, locateDirectory, once, pathParts } from './source.js';
import type { Budget, GitEntry, GitFile, GitSource, ReadOptions } from './source.js';

const maxListing = 64 * 1024 * 1024;

/** The absolute form of a path on this host, or undefined for anything else. */
export function localPath(text: string): string | undefined {
  if (text.startsWith('~/')) return join(homedir(), text.slice(2));
  return isAbsolute(text) ? resolve(text) : undefined;
}

/** Resolves all links first, so that none of them leads out of the permitted directories. */
export async function permittedDirectory(path: string, permitted: readonly string[]): Promise<string> {
  const roots = permitted.map(localPath).filter((root) => root !== undefined);
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    // Whether something exists elsewhere on this host is not told.
    throw new GitSourceError(roots.some((root) => within(path, root)) ? 'missing' : 'denied');
  }
  for (const root of roots) {
    const target = await realpath(root).catch(() => undefined);
    if (target !== undefined && within(real, target)) return real;
  }
  throw new GitSourceError('denied');
}

function isGitData(name: string): boolean {
  return name.toLowerCase() === '.git';
}

function kindOf(entry: Dirent): GitEntry['kind'] {
  // The replacement character stands for bytes that are not valid UTF-8.
  if (entry.name.includes('\uFFFD')) return 'other';
  if (entry.isFile()) return 'file';
  if (entry.isDirectory()) return 'directory';
  return entry.isSymbolicLink() ? 'link' : 'other';
}

/**
 * Reads a directory as it is now, including what was not committed. The content
 * of an initialized submodule belongs to it. Each file is read only once, so its
 * content stays the same for everyone who shares this source.
 */
export class DirectorySource implements GitSource {
  readonly origin: { kind: 'directory'; path: string };
  readonly #root: Directory;
  readonly #budget: Budget;
  readonly #signal: AbortSignal;
  readonly #files = new Map<string, Promise<GitFile>>();

  private constructor(path: string, root: Directory, budget: Budget, signal: AbortSignal) {
    this.origin = { kind: 'directory', path };
    this.#root = root;
    this.#budget = budget;
    this.#signal = signal;
  }

  /** The path must be permitted and must not contain any link. Close it after use. */
  static async open(path: string, budget: Budget, signal: AbortSignal): Promise<DirectorySource> {
    let root: Directory;
    try {
      root = await Directory.open(path);
    } catch {
      throw new GitSourceError('missing');
    }
    return new DirectorySource(path, root, budget, signal);
  }

  close(): Promise<void> {
    return this.#root.close();
  }

  async locate(path: string): Promise<GitEntry | undefined> {
    const parts = pathParts(path);
    let entry: GitEntry = { path: '', kind: 'directory' };
    for (const part of parts) {
      if (isGitData(part)) return undefined;
      const parent = entry.path;
      const names = await this.#within(parent, (directory) => directory.list());
      const found = names.find(({ name }) => name === part);
      if (found === undefined) {
        // A submodule that was not initialized looks like an empty directory.
        if (names.length === 0) await this.#checkSubmodules(parent);
        return undefined;
      }
      entry = { path: joinPath(parent, part), kind: kindOf(found) };
      if (entry.kind !== 'directory') return entry;
    }
    return entry;
  }

  async list(directory: string, { recursive = false }: { recursive?: boolean } = {}): Promise<GitEntry[]> {
    const { path } = await locateDirectory(this, directory);
    if (recursive) await this.#checkSubmodules(path);
    const entries: GitEntry[] = [];
    const visit = async (current: Directory, prefix: string): Promise<void> => {
      this.#checkSignal();
      for (const found of await current.list()) {
        if (isGitData(found.name)) continue;
        const entry: GitEntry = { path: joinPath(prefix, found.name), kind: kindOf(found) };
        if (!recursive || entry.kind !== 'directory') {
          entries.push(entry);
          continue;
        }
        const child = await current.directory(found.name);
        try {
          await visit(child, entry.path);
        } finally {
          await child.close();
        }
      }
    };
    await this.#within(path, (current) => visit(current, path));
    return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async read(entries: readonly GitEntry[], options?: ReadOptions): Promise<GitFile[]> {
    const files: GitFile[] = [];
    for (const { path, kind } of entries) {
      if (kind === 'link') throw new GitSourceError('link', path);
      if (kind !== 'file') throw new GitSourceError('unreadable', path);
      files.push(await once(this.#files, path, () => this.#read(path)));
    }
    return checkPointers(files, options);
  }

  async #read(path: string): Promise<GitFile> {
    this.#checkSignal();
    const parts = pathParts(path);
    const name = parts.pop() ?? '';
    let file: RegularFile;
    try {
      file = await this.#within(parts.join('/'), (parent) => parent.readFile(name, this.#budget.left));
    } catch (error) {
      throw new GitSourceError(isReadLimit(error) ? 'limit' : 'unreadable', path);
    }
    this.#budget.take(file.data.length, path);
    return { path, data: file.data, executable: file.executable };
  }

  submodule({ path }: GitEntry): Promise<GitSource> {
    // Its content is listed like that of any other directory.
    return Promise.reject(new GitSourceError('submodule', path));
  }

  #checkSignal(): void {
    if (!this.#signal.aborted) return;
    const reason: unknown = this.#signal.reason;
    const expired = reason instanceof Error && reason.name === 'TimeoutError';
    throw new GitSourceError(expired ? 'timeout' : 'cancelled');
  }

  /** Opens one directory after the other. A link that appears meanwhile is not followed. */
  async #within<T>(path: string, use: (directory: Directory) => Promise<T>): Promise<T> {
    const opened: Directory[] = [];
    let current = this.#root;
    try {
      for (const part of pathParts(path)) {
        current = await current.directory(part);
        opened.push(current);
      }
      return await use(current);
    } catch (error) {
      throw withoutHostPath(error, path);
    } finally {
      await Promise.all(opened.map((directory) => directory.close()));
    }
  }

  /**
   * Files of a submodule that was not initialized would be missing without a
   * notice. Checks the directory itself and all submodules below it.
   */
  async #checkSubmodules(path: string): Promise<void> {
    const parts = pathParts(path);
    const name = parts.pop();
    // From inside such a submodule, Git would not report it.
    const pending = [{ parent: parts.join('/'), name }];
    for (const { parent, name: only } of pending) {
      for (const link of await this.#submodules(parent, only)) {
        const found = joinPath(parent, link);
        if (!(await this.#initialized(found))) throw new GitSourceError('uninitialized', found);
        pending.push({ parent: found, name: undefined });
      }
    }
  }

  async #submodules(directory: string, name: string | undefined): Promise<ReadonlySet<string>> {
    const args = ['ls-files', '--stage', '-z', ...(name === undefined ? [] : ['--', name])];
    const { stdout, stderr, code } = await runGit(args, {
      cwd: join(this.origin.path, directory),
      env: offlineEnvironment(),
      maxBytes: maxListing,
      signal: this.#signal,
      place: directory === '' ? undefined : directory,
    });
    if (code !== 0) {
      // Without Git there are no submodules.
      if (/not a git repository/i.test(stderr.toString())) return new Set();
      throw new GitSourceError('repository', directory === '' ? undefined : directory);
    }
    const rows = stdout.toString().split('\0');
    const links = rows.filter((row) => row.startsWith('160000 '));
    return new Set(links.map((row) => row.slice(row.indexOf('\t') + 1)));
  }

  async #initialized(path: string): Promise<boolean> {
    try {
      const names = await this.#within(path, (directory) => directory.list());
      return names.some(({ name }) => isGitData(name));
    } catch {
      return false;
    }
  }
}

/** An error of the system quotes the path on this host. */
function withoutHostPath(error: unknown, path: string): unknown {
  // The caller tells the limit apart, because it knows the name of the file.
  if (error instanceof GitSourceError || isReadLimit(error)) return error;
  return new GitSourceError('unreadable', path === '' ? undefined : path);
}

function isReadLimit(error: unknown): boolean {
  return error instanceof Error && error.name === 'ReadLimitError';
}
