import { posix } from 'node:path';

import type { GitUrl } from '@sacty/config/git-url';

import { GitSourceError } from './error.js';

export interface GitLocation {
  /** An HTTPS or SSH URL, an absolute path or a path that starts with "~/". */
  repository: string;
  /** A branch or, if there is none, a tag. A full name selects one of them. */
  ref?: string | undefined;
  /** A commit that was fixed earlier. It is read instead of the reference. */
  commit?: string | undefined;
}

/** What was read. A path on this host must never be returned from an API. */
export type GitOrigin =
  /** The reference has its full name. It is absent if only a commit is known. */
  | { kind: 'remote'; url: GitUrl; commit: string; ref?: string }
  | { kind: 'repository'; path: string; commit: string; ref?: string }
  /** The current content, whether or not it was committed. */
  | { kind: 'directory'; path: string };

export interface GitEntry {
  /** Relative to the root of the repository, which itself is empty. */
  path: string;
  /** Only a file can be read. `other` is a special file or a name that is not valid UTF-8. */
  kind: 'file' | 'directory' | 'link' | 'submodule' | 'other';
  /** The object in Git, for a submodule its commit. Absent for current content. */
  oid?: string;
  /** Of a file. Absent for current content until it is read. */
  executable?: boolean;
}

export interface GitFile {
  path: string;
  data: Uint8Array;
  executable: boolean;
  /** The content is in Git LFS and cannot be read. The data only identifies it. */
  pointer?: true;
}

/** A commit that changed something. The title is as somebody has written it. */
export interface GitChange {
  commit: string;
  /** In milliseconds since the Unix epoch. */
  at: number;
  title: string;
}

export interface ReadOptions {
  /** Marks the pointers of Git LFS instead of failing, if a file may turn out to be unused. */
  pointers?: boolean;
}

/** One version of a repository. Links are reported but never followed. */
export interface GitSource {
  readonly origin: GitOrigin;
  /**
   * Finds one path. If a link, a submodule or a file is in the way, that entry is
   * returned, so compare its path with the requested one.
   */
  locate(path: string): Promise<GitEntry | undefined>;
  /** Lists one directory or, if recursive, everything below it except directories. */
  list(directory: string, options?: { recursive?: boolean }): Promise<GitEntry[]>;
  /** Reads files in the given order, in one transfer. A pointer of Git LFS is an error by default. */
  read(entries: readonly GitEntry[], options?: ReadOptions): Promise<GitFile[]>;
  /** Opens the commit that this version fixes for a submodule. */
  submodule(entry: GitEntry): Promise<GitSource>;
}

/** Bounds the content that is held in memory, over all sources of one session. */
export class Budget {
  #left: number;

  constructor(bytes: number) {
    this.#left = bytes;
  }

  get left(): number {
    return this.#left;
  }

  take(bytes: number, path: string): void {
    if (bytes > this.#left) throw new GitSourceError('limit', path);
    this.#left -= bytes;
  }
}

// The whole file has this form, so a text that only quotes a pointer is not one.
const pointerPattern =
  /^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v1\n(?:ext-\S+ \S+\n)*oid sha256:[\da-f]{64}\nsize \d+\n?$/;
/** By its specification, a pointer is smaller. */
const maxPointer = 1024;

/** Keeps the pointers of Git LFS from passing as the content they stand for. */
export function checkPointers(files: readonly GitFile[], { pointers = false }: ReadOptions = {}): GitFile[] {
  return files.map((file): GitFile => {
    const { path, data } = file;
    if (data.length >= maxPointer || !pointerPattern.test(Buffer.from(data).toString('latin1'))) return file;
    if (pointers) return { ...file, pointer: true };
    throw new GitSourceError(
      'unreadable',
      path,
      'Git LFS の本文は取得できません。通常のファイルとして Git に登録するか、手元の内容なら先に本文を取り込んでください',
    );
  });
}

/** Splits a path inside a repository. The root has no parts. */
export function pathParts(path: string): string[] {
  const normal = posix.normalize(path).replace(/\/$/, '');
  if (path.startsWith('/') || path.includes('\0') || normal === '..' || normal.startsWith('../')) {
    throw new GitSourceError('invalid', undefined, 'リポジトリの中の相対パスを指定してください');
  }
  return normal === '.' ? [] : normal.split('/');
}

export function joinPath(directory: string, name: string): string {
  return directory === '' ? name : `${directory}/${name}`;
}

/** Locates a directory for a listing. Nothing in the way of it is passed. */
export async function locateDirectory(source: GitSource, path: string): Promise<GitEntry> {
  const wanted = pathParts(path).join('/');
  const entry = await source.locate(wanted);
  if (entry?.kind === 'link') throw new GitSourceError('link', entry.path);
  if (entry?.kind !== 'directory') throw new GitSourceError('missing', wanted);
  return entry;
}

/** Shares one run between equal requests. A failure is not remembered. */
export function once<T>(cache: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
  const known = cache.get(key);
  if (known !== undefined) return known;
  const started = start();
  cache.set(key, started);
  started.catch(() => cache.delete(key));
  return started;
}
