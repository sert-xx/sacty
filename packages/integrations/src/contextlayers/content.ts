import { filesToOpen, usesPath } from '@sacty/config/sacty-v1';
import type { Layer, LayerEntry } from '@sacty/config/sacty-v1';
import type { SubmoduleVersion } from '@sacty/contracts/config';
import { createFile } from '@sacty/system/worktree/files';

import { GitSourceError } from '../gitsource/error.js';
import { joinPath } from '../gitsource/source.js';
import type { GitEntry, GitSource } from '../gitsource/source.js';

export interface LayerContent {
  entries: Layer['entries'];
  /** Only those that the layer needed, in the order in which they were opened. */
  submodules: SubmoduleVersion[];
}

/** Far more than any guidance has. Submodules can multiply when they contain each other's versions. */
const maxSubmodules = 200;

/**
 * Reads what one layer consists of. Everything is listed first, because the
 * names decide which files are needed. No other file is opened.
 */
export async function readContent(source: GitSource, directory: string): Promise<LayerContent> {
  const walk = new Walk(directory);
  await walk.enter(source, '');
  return { entries: await walk.read(), submodules: walk.submodules };
}

/** The mount is the path of a submodule from the root of the outer repository, where it is empty. */
class Walk {
  readonly submodules: SubmoduleVersion[] = [];
  readonly #directory: string;
  readonly #entries = new Map<string, LayerEntry>();
  readonly #files = new Map<string, { source: GitSource; entry: GitEntry }>();

  constructor(directory: string) {
    this.#directory = directory;
  }

  /** Finds the directory of the layer, which can be inside of a submodule. */
  async enter(source: GitSource, mount: string): Promise<void> {
    const directory = below(this.#directory, mount);
    const place = await source.locate(directory);
    if (place?.kind === 'submodule') {
      return this.enter(await this.#open(source, place, mount), joinPath(mount, place.path));
    }
    if (place?.kind === 'link') throw new GitSourceError('link', joinPath(mount, place.path));
    if (place?.kind !== 'directory') {
      const reason = 'フォルダーがありません。規約の場所と extends の指定を確認してください';
      throw new GitSourceError('invalid', this.#directory, reason);
    }
    const found = await source.list(directory);
    // A submodule that was not initialized looks empty. Only a recursive listing reports it.
    if (found.length === 0) await source.list(directory, { recursive: true });
    for (const entry of found) await this.#add(source, entry, mount);
  }

  async #add(source: GitSource, entry: GitEntry, mount: string): Promise<void> {
    const path = below(joinPath(mount, entry.path), this.#directory);
    if (!usesPath(path)) return;
    const { kind } = entry;
    if (kind === 'file') {
      this.#files.set(path, { source, entry });
      this.#entries.set(path, 'unread');
    } else if (kind === 'link' || kind === 'other') {
      this.#entries.set(path, kind);
    } else if (!usesPath(`${path}/x`)) {
      // It takes the place of a single file, which would otherwise seem to be absent.
      this.#entries.set(path, 'other');
    } else if (kind === 'directory') {
      const children = await source.list(entry.path, { recursive: true });
      for (const child of children) await this.#add(source, child, mount);
    } else {
      const inner = await this.#open(source, entry, mount);
      const children = await inner.list('.', { recursive: true });
      for (const child of children) await this.#add(inner, child, joinPath(mount, entry.path));
    }
  }

  async #open(source: GitSource, entry: GitEntry, mount: string): Promise<GitSource> {
    const path = joinPath(mount, entry.path);
    if (this.submodules.length >= maxSubmodules) {
      const reason = `1 つの層で使えるサブモジュールは、入れ子を含めて ${maxSubmodules} 件までです`;
      throw new GitSourceError('limit', path, reason);
    }
    const inner = await source.submodule(entry);
    if (inner.origin.kind !== 'remote') throw new GitSourceError('submodule', path);
    const { commit, url } = inner.origin;
    this.submodules.push({ path, url: url.url, commit });
    return inner;
  }

  async read(): Promise<Layer['entries']> {
    const wanted = filesToOpen(this.#files.keys());
    const files = [...this.#files].filter(([path]) => wanted.has(path));
    // One transfer for each repository.
    for (const [source, group] of Map.groupBy(files, ([, file]) => file.source)) {
      // A later layer can still replace or remove the file, so only the composition can judge a pointer.
      const contents = await source.read(
        group.map(([, { entry }]) => entry),
        { pointers: true },
      );
      for (const [index, { data, executable, pointer }] of contents.entries()) {
        this.#entries.set(group[index][0], pointer ? 'pointer' : createFile(data, executable));
      }
    }
    return Object.fromEntries(this.#entries);
  }
}

/** The rest of a path that is known to be inside of a directory. */
function below(path: string, directory: string): string {
  return directory === '' ? path : path.slice(directory.length + 1);
}
