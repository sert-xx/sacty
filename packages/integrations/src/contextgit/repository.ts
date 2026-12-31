import type { PullState } from '@sacty/contracts/task';

/** An item below the directory of a layer. Its content has not been read. */
export interface TreeEntry {
  /** Relative to the directory of the layer. */
  path: string;
  mode: string;
  type: string;
  oid: string;
  /** NaN for anything other than a file. */
  size: number;
}

/** Reads objects without a checkout. Any failure is a rejection. */
export interface ContextRepository {
  resolve(ref: string, signal: AbortSignal): Promise<string>;
  /** Returns nothing if the directory does not exist. */
  list(commit: string, directory: string | undefined, signal: AbortSignal): Promise<TreeEntry[]>;
  read(entry: TreeEntry, signal: AbortSignal): Promise<Uint8Array>;
}

/** One new file content on top of a known commit, saved without a review. */
export interface ContextUpdate {
  /** The full name of the branch. */
  ref: string;
  base: string;
  path: string;
  text: string;
  title: string;
}

export interface SavedUpdate {
  commit: string;
  url?: string;
  pull?: PullState;
}
