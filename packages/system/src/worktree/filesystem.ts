import { constants, type Dirent } from 'node:fs';
import { type FileHandle, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import type { Delta, File, Files } from '@sacty/contracts/worktree';

import { checkFiles, compare, createFile, fileData } from './files.js';
import { LimitError, maxFile, maxFiles, maxTotal } from './limits.js';
import { safePath, safeSource, within } from './paths.js';

// Linux resolves each name relative to an open directory through /proc, so a
// directory replaced by a link after it was opened is never followed. macOS has
// no such path, but O_NOFOLLOW_ANY refuses a link in any part of a path. Node
// does not name that flag.
const anchored = process.platform === 'linux';
const noFollow = process.platform === 'darwin' ? 0x2000_0000 : constants.O_NOFOLLOW;

const generatedDirs: ReadonlySet<string> = new Set([
  'node_modules',
  '__pycache__',
  '.venv',
  '.pytest_cache',
  '.cache',
  '.next',
  '.turbo',
  '.gradle',
  'target',
  'coverage',
]);

class ReadLimitError extends Error {
  constructor() {
    super('読み取りサイズの上限を超えています');
    this.name = 'ReadLimitError';
  }
}

export interface RegularFile {
  data: Buffer;
  executable: boolean;
}

/** An open directory. Every name given to it must be a single path part. */
export class Directory {
  readonly #handle: FileHandle;
  readonly #path: string;

  private constructor(handle: FileHandle, path: string) {
    this.#handle = handle;
    this.#path = path;
  }

  /** The path must be absolute and must not contain any link. */
  static async open(path: string): Promise<Directory> {
    if (process.platform !== 'linux' && process.platform !== 'darwin') {
      throw new Error('作業領域は Linux と macOS でのみ利用できます');
    }
    return Directory.#openAt(path, path);
  }

  static async #openAt(location: string, path: string): Promise<Directory> {
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | noFollow;
    return new Directory(await open(location, flags), path);
  }

  #self(): string {
    return anchored ? `/proc/self/fd/${this.#handle.fd}` : this.#path;
  }

  list(): Promise<Dirent[]> {
    return readdir(this.#self(), { withFileTypes: true });
  }

  directory(part: string): Promise<Directory> {
    return Directory.#openAt(join(this.#self(), part), join(this.#path, part));
  }

  async makeDirectory(part: string): Promise<Directory> {
    try {
      await mkdir(join(this.#self(), part), 0o700);
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
    return this.directory(part);
  }

  /** Never truncates or replaces an existing file. */
  async createFile(part: string, data: Uint8Array, executable: boolean): Promise<void> {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
    const handle = await open(join(this.#self(), part), flags, executable ? 0o700 : 0o600);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
  }

  /** Rejects links, special files, aliases and files that change size. */
  async readFile(part: string, limit: number): Promise<RegularFile> {
    // O_NONBLOCK keeps a named pipe from waiting for a writer.
    const flags = constants.O_RDONLY | constants.O_NONBLOCK | noFollow;
    const handle = await open(join(this.#self(), part), flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1) {
        throw new Error('通常ファイル以外または複数リンクです');
      }
      if (info.size > limit) throw new ReadLimitError();
      // The spare byte reveals a file that grew after its size was checked.
      const buffer = Buffer.allocUnsafe(info.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length !== info.size) throw new Error('読み取り中にファイルが変更されました');
      return { data: buffer.subarray(0, length), executable: (info.mode & 0o111) !== 0 };
    } finally {
      await handle.close();
    }
  }

  close(): Promise<void> {
    return this.#handle.close();
  }
}

/** Opens a directory chosen by the operator, which may itself be a link. */
export async function openRoot(dir: string): Promise<Directory> {
  return Directory.open(await realpath(dir));
}

/** The root must be operator-controlled. Nothing below it is trusted. */
export async function readRegular(root: Directory, name: string, limit: number): Promise<RegularFile> {
  if (!safePath(name)) throw new Error('読み取れないファイル名です');
  const { parents, last } = splitPath(name);
  return descend(root, parents, false, (parent) => parent.readFile(last, limit));
}

/**
 * Creates a new directory with exactly these files. It appears under its final
 * name only when complete, and existing content is never overwritten.
 */
export async function materialize(dir: string, files: Files): Promise<void> {
  checkFiles(files);
  const target = resolve(dir);
  if (!(await absent(target))) throw new Error('展開先が既に存在します');
  const staged = await mkdtemp(join(dirname(target), `.${basename(target)}-`));
  try {
    const root = await openWorkspace(staged);
    try {
      for (const [parents, group] of groupByDirectory(files)) {
        await descend(root, parents, true, async (parent) => {
          for (const [part, file] of group) {
            await parent.createFile(part, fileData(file), file.executable ?? false);
          }
        });
      }
    } finally {
      await root.close();
    }
    // If the target appeared meanwhile, this fails unless it is an empty directory.
    await rename(staged, target);
  } catch (error) {
    await rm(staged, { recursive: true, force: true });
    throw error;
  }
}

/** Reads the changes made to a directory that started as `base`. */
export async function collect(dir: string, base: Files): Promise<Delta> {
  const found = new Map<string, File>();
  let total = 0;

  async function read(parent: Directory, part: string, name: string): Promise<void> {
    if (found.size >= maxFiles) throw new LimitError('count');
    const left = maxTotal - total;
    try {
      const { data, executable } = await parent.readFile(part, Math.min(maxFile, left));
      total += data.length;
      found.set(name, createFile(data, executable));
    } catch (error) {
      if (error instanceof ReadLimitError) throw new LimitError(left < maxFile ? 'total' : 'file');
      throw new Error('作業結果のファイルを読み取れません', { cause: error });
    }
  }

  async function visit(parent: Directory, prefix: string): Promise<void> {
    for (const entry of await parent.list()) {
      const name = prefix + entry.name;
      if (!safeSource(name) || entry.isSymbolicLink()) {
        throw new Error('作業結果に保護対象のパスまたはリンクがあります');
      }
      if (!entry.isDirectory()) {
        await read(parent, entry.name, name);
      } else if (generatedDirs.has(entry.name)) {
        // Build output is ignored, but accepted files below it are not deletions.
        for (const [path, file] of Object.entries(base)) {
          if (within(path, name)) found.set(path, file);
        }
      } else {
        const child = await parent.directory(entry.name);
        try {
          await visit(child, `${name}/`);
        } finally {
          await child.close();
        }
      }
    }
  }

  const root = await openWorkspace(dir);
  try {
    await visit(root, '');
  } finally {
    await root.close();
  }
  const files: Files = Object.fromEntries(found);
  checkFiles(files);
  return compare(base, files);
}

/**
 * Resumes after an interruption. A missing directory is created. An existing one
 * is left exactly as it is, and the edits already made in it are returned.
 */
export async function recover(dir: string, files: Files): Promise<Delta> {
  if (!(await absent(resolve(dir)))) return collect(dir, files);
  await materialize(dir, files);
  return {};
}

/**
 * Whether every given file still has its content and executable bit. Commands
 * may add other files. Anything that cannot be read counts as changed.
 */
export async function unchanged(dir: string, files: Files): Promise<boolean> {
  try {
    const root = await openWorkspace(dir);
    try {
      for (const [parents, group] of groupByDirectory(files)) {
        const same = await descend(root, parents, false, async (parent) => {
          for (const [part, file] of group) {
            const actual = await parent.readFile(part, maxFile);
            if (actual.executable !== (file.executable ?? false)) return false;
            if (!actual.data.equals(fileData(file))) return false;
          }
          return true;
        });
        if (!same) return false;
      }
      return true;
    } finally {
      await root.close();
    }
  } catch {
    return false;
  }
}

// A worker may have replaced the workspace itself, so only its parent resolves.
async function openWorkspace(dir: string): Promise<Directory> {
  const path = resolve(dir);
  return Directory.open(join(await realpath(dirname(path)), basename(path)));
}

async function descend<T>(
  root: Directory,
  parts: readonly string[],
  create: boolean,
  use: (parent: Directory) => Promise<T>,
): Promise<T> {
  const opened: Directory[] = [];
  let current = root;
  try {
    for (const part of parts) {
      current = await (create ? current.makeDirectory(part) : current.directory(part));
      opened.push(current);
    }
    return await use(current);
  } finally {
    await Promise.all(opened.map((directory) => directory.close()));
  }
}

function splitPath(name: string): { parents: string[]; last: string } {
  const parents = name.split('/');
  const last = parents.pop() ?? '';
  return { parents, last };
}

// Each directory is opened once, however many files it holds.
function groupByDirectory(files: Files): [string[], [string, File][]][] {
  const groups = new Map<string, [string[], [string, File][]]>();
  for (const [name, file] of Object.entries(files)) {
    if (!safeSource(name)) throw new Error('対象にできないファイルパスです');
    const { parents, last } = splitPath(name);
    const key = parents.join('/');
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [parents, [[last, file]]]);
    else group[1].push([last, file]);
  }
  return [...groups.values()];
}

async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return true;
    throw error;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
