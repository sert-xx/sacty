/** A regular file. No other kind of file crosses this boundary. */
export interface File {
  /** Base64. Empty content is an empty string. */
  data: string;
  executable?: boolean;
}

/** Files by their path relative to the repository root. */
export type Files = Record<string, File>;

/** Changes by path. A null value represents an explicit deletion. */
export type Delta = Record<string, File | null>;

export interface Snapshot {
  commit: string;
  files: Files;
  /** The number of files left out of the snapshot. */
  excluded: number;
  /** A new file at one of these paths would hide a protected file. */
  reserved_dirs?: Record<string, true>;
}

export interface Diff {
  patch: string;
  paths: string[];
  added: number;
  deleted: number;
}

/** An inventory item. The file itself has not been opened. */
export interface Entry {
  path: string;
  oid: string;
  size: number;
}
