import { parseTree } from '@sacty/system/worktree/objects';
import type { TreeRow } from '@sacty/system/worktree/objects';

import { GitSourceError } from './error.js';
import type { Repository } from './repository.js';
import { checkPointers, joinPath, locateDirectory, pathParts } from './source.js';
import type { Budget, GitEntry, GitFile, GitOrigin, GitSource, ReadOptions } from './source.js';

/** Opens the commit of a submodule. The URL is as written in `.gitmodules`. */
export type OpenSubmodule = (url: string, commit: string, path: string) => Promise<GitSource>;

type CommittedOrigin = Exclude<GitOrigin, { kind: 'directory' }>;

// Only names are listed, so this is enough for several hundred thousand files.
const maxListing = 64 * 1024 * 1024;
/** More than the line that precedes each object in the output of `git cat-file`. */
const headerBytes = 100;

const kinds: Readonly<Record<string, GitEntry['kind']>> = {
  '040000': 'directory',
  '100644': 'file',
  '100755': 'file',
  '120000': 'link',
  '160000': 'submodule',
};

function toEntry({ mode, oid, path: name, exact }: TreeRow, directory: string): GitEntry {
  const path = joinPath(directory, name);
  const kind = exact ? (kinds[mode] ?? 'other') : 'other';
  return kind === 'file' ? { path, kind, oid, executable: mode === '100755' } : { path, kind, oid };
}

/** Reads one commit from the objects of a repository, without a checkout. */
export class CommittedSource implements GitSource {
  readonly origin: CommittedOrigin;
  readonly #repository: Repository;
  readonly #budget: Budget;
  readonly #openSubmodule: OpenSubmodule;
  #urls: Promise<Map<string, string | undefined>> | undefined;

  constructor(origin: CommittedOrigin, repository: Repository, budget: Budget, openSubmodule: OpenSubmodule) {
    this.origin = origin;
    this.#repository = repository;
    this.#budget = budget;
    this.#openSubmodule = openSubmodule;
  }

  async locate(path: string): Promise<GitEntry | undefined> {
    const parts = pathParts(path);
    if (parts.length === 0) return { path: '', kind: 'directory', oid: this.origin.commit };
    const found = await this.#find(parts.join('/'));
    if (found !== undefined) return found;
    // Git does not name what is in the way, so ask for one part after the other.
    for (let count = 1; count < parts.length; count++) {
      const parent = await this.#find(parts.slice(0, count).join('/'));
      if (parent?.kind !== 'directory') return parent;
    }
    return undefined;
  }

  async #find(path: string): Promise<GitEntry | undefined> {
    const rows = await this.#tree([this.origin.commit, '--', path]);
    return rows.find((entry) => entry.path === path);
  }

  async list(directory: string, { recursive = false }: { recursive?: boolean } = {}): Promise<GitEntry[]> {
    const { path, oid = '' } = await locateDirectory(this, directory);
    return this.#tree([...(recursive ? ['-r'] : []), oid], path);
  }

  async #tree(args: readonly string[], directory = ''): Promise<GitEntry[]> {
    const options = { maxBytes: maxListing, place: directory === '' ? undefined : directory };
    const listing = await this.#repository.offline(['ls-tree', '-z', '--full-tree', ...args], options);
    return parseTree(listing).map((row) => toEntry(row, directory));
  }

  async read(entries: readonly GitEntry[], options?: ReadOptions): Promise<GitFile[]> {
    const paths = new Map<string, string>();
    for (const { path, kind, oid } of entries) {
      if (kind === 'link') throw new GitSourceError('link', path);
      if (kind !== 'file' || oid === undefined) throw new GitSourceError('unreadable', path);
      if (!paths.has(oid)) paths.set(oid, path);
    }
    const contents = await this.#contents(paths);
    const files = entries.map(({ path, oid = '', executable = false }) => {
      const data = contents.get(oid);
      if (data === undefined) throw new GitSourceError('unreadable', path);
      return { path, data, executable };
    });
    return checkPointers(files, options);
  }

  /** Takes a path for each object, to name it in an error. */
  async #contents(paths: ReadonlyMap<string, string>): Promise<Map<string, Uint8Array>> {
    const contents = new Map<string, Uint8Array>();
    if (paths.size === 0) return contents;
    const oids = [...paths.keys()];
    await this.#repository.prefetch(oids);

    // The sizes are checked before any content is held in memory.
    const input = oids.map((oid) => `${oid}\n`).join('');
    const headers = oids.length * headerBytes;
    const list = await this.#repository.offline(['cat-file', '--batch-check'], { input, maxBytes: headers });
    const lines = list.toString('latin1').split('\n');
    let total = 0;
    const sizes = [...paths].map(([oid, path], index) => {
      const [found, type, size = ''] = (lines[index] ?? '').split(' ');
      if (found !== oid || type !== 'blob' || !/^\d+$/.test(size)) throw new GitSourceError('unreadable', path);
      this.#budget.take(Number(size), path);
      total += Number(size);
      return { oid, path, size: Number(size) };
    });

    const options = { input, maxBytes: total + headers };
    const output = await this.#repository.offline(['cat-file', '--batch'], options);
    let at = 0;
    for (const { oid, path, size } of sizes) {
      const start = output.indexOf('\n', at) + 1;
      const header = output.toString('latin1', at, start);
      if (header !== `${oid} blob ${size}\n` || output.length <= start + size) {
        throw new GitSourceError('unreadable', path);
      }
      contents.set(oid, output.subarray(start, start + size));
      at = start + size + 1;
    }
    return contents;
  }

  async submodule({ path, kind, oid }: GitEntry): Promise<GitSource> {
    if (kind !== 'submodule' || oid === undefined) throw new GitSourceError('submodule', path);
    this.#urls ??= this.#submoduleUrls();
    const url = (await this.#urls).get(path);
    if (url === undefined) throw new GitSourceError('submodule', path);
    return this.#openSubmodule(url, oid, path);
  }

  /** The URLs by path. A path that is listed twice has none, because either could be meant. */
  async #submoduleUrls(): Promise<Map<string, string | undefined>> {
    const file = await this.locate('.gitmodules');
    if (file === undefined) return new Map();
    if (file.kind !== 'file' || file.oid === undefined) throw new GitSourceError('submodule', file.path);
    await this.#repository.prefetch([file.oid]);
    // Git reads its own format. It does not follow an include in such a file.
    const args = ['config', '--blob', file.oid, '--null', '--list'];
    const output = await this.#repository.offline(args, { place: file.path });

    const paths: [name: string, path: string][] = [];
    const urls = new Map<string, string>();
    for (const setting of output.toString().split('\0')) {
      const end = setting.indexOf('\n');
      const [, name, field] = /^submodule\.(.+)\.(path|url)$/s.exec(setting.slice(0, end)) ?? [];
      if (end < 0 || name === undefined) continue;
      const value = setting.slice(end + 1);
      if (field === 'url') urls.set(name, value);
      else paths.push([name, value.replace(/\/$/, '')]);
    }
    const found = new Map<string, string | undefined>();
    for (const [name, path] of paths) found.set(path, found.has(path) ? undefined : urls.get(name));
    return found;
  }
}
