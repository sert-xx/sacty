import type { Entry } from '@sacty/contracts/worktree';

const maxFile = 256 * 1024;
const maxFiles = 32;
const maxBytes = 1024 * 1024;
/** No larger file can be read from any repository. */
const maxLock = 4 * 1024 * 1024;

/**
 * Opens small definitions of one commit. The limits keep a survey cheap, also
 * for a repository on GitHub, where every file takes a call. A file that did
 * not fit is remembered, because its absence must not look like an answer.
 */
export class DefinitionReader {
  readonly #entries: ReadonlyMap<string, Entry>;
  readonly #read: (entries: readonly Entry[]) => Promise<ReadonlyMap<string, string>>;
  readonly #texts = new Map<string, string>();
  readonly #skipped = new Set<string>();
  #files = 0;
  #bytes = 0;
  #largeLock = false;

  constructor(
    entries: readonly Entry[],
    read: (entries: readonly Entry[]) => Promise<ReadonlyMap<string, string>>,
  ) {
    this.#entries = new Map(entries.map((entry) => [entry.path, entry]));
    this.#read = read;
  }

  /** The files that did not fit into the limits. */
  get skipped(): string[] {
    return [...this.#skipped];
  }

  has(path: string): boolean {
    return this.#entries.has(path);
  }

  /** Makes the texts available. The first files are the most important ones. */
  async open(paths: readonly string[]): Promise<void> {
    const wanted: Entry[] = [];
    for (const path of new Set(paths)) {
      const entry = this.#entries.get(path);
      if (entry === undefined || this.#texts.has(path) || this.#skipped.has(path)) continue;
      if (entry.size === 0 && this.#files < maxFiles) this.#texts.set(path, '');
      else if (this.#admit(entry)) wanted.push(entry);
      else this.#skipped.add(path);
    }
    await this.#load(wanted);
  }

  /**
   * Makes lock files available within the same limits, except that one of them
   * can be large, as in most big projects. The others stay without a text. They
   * do not count as skipped, because only the version that they fix is unknown.
   */
  async openLocks(paths: readonly string[]): Promise<void> {
    const wanted: Entry[] = [];
    for (const path of new Set(paths)) {
      const entry = this.#entries.get(path);
      if (entry === undefined || entry.size === 0 || this.#texts.has(path)) continue;
      if (!this.#admit(entry)) {
        if (this.#largeLock || entry.size > maxLock) continue;
        this.#largeLock = true;
      }
      wanted.push(entry);
    }
    await this.#load(wanted);
  }

  /**
   * Makes one more text available if it is small and still fits into the limits.
   * No requirement depends on it, so it never counts as skipped.
   */
  async openExtra(path: string, limit: number): Promise<boolean> {
    const entry = this.#entries.get(path);
    if (entry === undefined || entry.size > limit) return false;
    if (this.#texts.has(path)) return true;
    if (entry.size === 0) this.#texts.set(path, '');
    else if (this.#admit(entry)) await this.#load([entry]);
    return this.#texts.has(path);
  }

  /** Undefined unless the file has been opened. */
  text(path: string): string | undefined {
    return this.#texts.get(path);
  }

  #admit({ size }: Entry): boolean {
    if (size > maxFile || this.#files === maxFiles || this.#bytes + size > maxBytes) return false;
    this.#files++;
    this.#bytes += size;
    return true;
  }

  async #load(wanted: readonly Entry[]): Promise<void> {
    if (wanted.length === 0) return;
    for (const [path, text] of await this.#read(wanted)) this.#texts.set(path, text);
  }
}
