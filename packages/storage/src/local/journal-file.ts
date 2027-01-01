import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  type Stats,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { StoreError } from '@sacty/contracts/store';

const databaseFile = 'sacty-v2.db';
/** SQLite adds these files next to a database. */
const suffixes = ['-wal', '-shm', '-journal'];
const stagingPrefix = '.create-';
const stagedFiles: ReadonlySet<string> = new Set(['', ...suffixes].map((suffix) => databaseFile + suffix));

// Written to the file header when the file is created. Existing data is
// recognized by these values. Increase the format whenever stored data changes
// its meaning: a file with another format is refused and left alone.
const applicationId = 0x53325632;
const format = 2;

const tables = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL, request_key TEXT UNIQUE NOT NULL, input_hash TEXT NOT NULL,
    state TEXT NOT NULL, rev INTEGER NOT NULL, attempts INTEGER NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE INDEX tasks_updated ON tasks(updated,id);
  CREATE INDEX tasks_execution ON tasks(state,updated,id);
  CREATE TABLE events (
    task TEXT NOT NULL REFERENCES tasks(id), rev INTEGER NOT NULL,
    at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL,
    PRIMARY KEY(task,rev));
  CREATE TABLE page_slots (slot_key TEXT PRIMARY KEY NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE objects (
    task TEXT NOT NULL REFERENCES tasks(id), name TEXT NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY(task,name));
  CREATE INDEX objects_by_name ON objects(name,task);`;

/** With `existing`, a missing directory is reported instead of created. */
export function prepareDirectory(directory: string, existing: boolean): string {
  if (!directory) throw new StoreError('directory');
  const path = resolve(directory);
  if (!existing) mkdirSync(path, { recursive: true, mode: 0o700 });
  else if (find(path) === undefined) throw new StoreError('absent');
  const info = lstatSync(path);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new StoreError('directory');
  return path;
}

/**
 * Starts a journal in an empty directory, unless only an existing one is
 * wanted, or continues a journal of this format. Anything else is refused before
 * SQLite could write to it, recover it or add a file next to it.
 */
export function openJournal(directory: string, existing: boolean): DatabaseSync {
  const path = join(directory, databaseFile);
  if (inspect(path) === 'unused') {
    if (existing) throw new StoreError('absent');
    create(path);
    if (inspect(path) === 'unused') throw new StoreError('storage');
  }
  // Unlike a path, this URL never creates an empty file.
  const db = new DatabaseSync(fileUrl(path, 'mode=rw'), { timeout: 5000 });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    // Check again with the contents of a WAL left by an interrupted process.
    if (!isJournal(db)) throw new StoreError('storage');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function fileUrl(path: string, query: string): URL {
  const url = pathToFileURL(path);
  url.search = query;
  return url;
}

function isJournal(db: DatabaseSync): boolean {
  const known = db.prepare(
    `SELECT count(*) AS tables FROM sqlite_master
     WHERE type='table' AND name IN ('tasks','events','page_slots','objects')`,
  );
  return (
    db.prepare('PRAGMA application_id').get()?.application_id === applicationId &&
    db.prepare('PRAGMA user_version').get()?.user_version === format &&
    known.get()?.tables === 4
  );
}

function find(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false });
}

/** Never writes, except to complete the last step of our own creation. */
function inspect(path: string): 'unused' | 'journal' {
  // Look at the database last. Other processes may be creating it, and SQLite
  // adds the other files only next to an existing database.
  const beside = suffixes.map((suffix) => find(path + suffix));
  const main = find(path);
  // Through a link, SQLite would change a file that is kept elsewhere. Links in
  // the parent path are fine: /tmp is one on macOS.
  for (const info of [main, ...beside]) {
    if (info !== undefined && !info.isFile()) throw new StoreError('storage');
  }
  if (beside.some((info) => info !== undefined && info.nlink > 1)) throw new StoreError('storage');
  if (main === undefined) {
    // SQLite would delete a WAL without a database, although it may hold somebody's last changes.
    if (beside.some((info) => info !== undefined)) throw new StoreError('storage');
    if (isVacant(dirname(path))) return 'unused';
    // Another process may have completed the database since we looked for it.
    if (find(path) === undefined) throw new StoreError('storage');
    return inspect(path);
  }
  if (!isRecognized(path)) throw new StoreError('storage');
  if (main.nlink > 1) {
    removeStagingLinks(dirname(path), main);
    if (find(path)?.nlink !== 1) throw new StoreError('storage');
  }
  return 'journal';
}

function isRecognized(path: string): boolean {
  if (matches(path, false)) return true;
  // During a checkpoint, the header may already count pages that exist only in
  // the WAL. Without unfinished changes, it means that the file was cut off.
  // Look again in either case: another process may just have completed them.
  const unfinished = find(`${path}-wal`) !== undefined || find(`${path}-journal`) !== undefined;
  return matches(path, unfinished);
}

/**
 * An immutable connection takes no locks, ignores a WAL and creates no files.
 * Reading the file with node:fs is not an option: closing it would drop the
 * POSIX locks of another store in this process.
 */
function matches(path: string, unfinished: boolean): boolean {
  let db: DatabaseSync | undefined;
  try {
    // SQLite tolerates a missing page only with a writable schema, which the defensive mode prevents.
    const options = { readOnly: true, defensive: !unfinished };
    db = new DatabaseSync(fileUrl(path, 'mode=ro&immutable=1'), options);
    if (unfinished) db.exec('PRAGMA writable_schema=ON');
    return isJournal(db);
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Whatever is in the directory may belong to another product or version, even
 * without a database. No file is opened to find out. Only the creations of other
 * processes, running or interrupted, do not count.
 */
function isVacant(directory: string): boolean {
  return readdirSync(directory, { withFileTypes: true }).every(
    (entry) =>
      entry.isDirectory() && entry.name.startsWith(stagingPrefix) && isStaging(join(directory, entry.name)),
  );
}

function isStaging(directory: string): boolean {
  try {
    return readdirSync(directory, { withFileTypes: true }).every(
      (entry) => entry.isFile() && stagedFiles.has(entry.name),
    );
  } catch (error) {
    // The process that created it has removed it since.
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }
}

/**
 * Builds the database in a private subdirectory and gives it the final name in
 * one step. If several processes do this, the first one wins. After an
 * interruption, the name is either unused or refers to a complete database.
 */
function create(path: string): void {
  const directory = dirname(path);
  const staging = mkdtempSync(join(directory, stagingPrefix));
  try {
    const staged = join(staging, databaseFile);
    const db = new DatabaseSync(staged);
    try {
      // Changing to WAL last leaves nothing outside the main file. Doing it when
      // the journal is opened would fail while another process is opening it.
      db.exec(`BEGIN; ${tables}
        PRAGMA application_id=${applicationId}; PRAGMA user_version=${format}; COMMIT;
        PRAGMA journal_mode=WAL;`);
    } finally {
      db.close();
    }
    // Unlike a rename, a link never replaces a file that has appeared meanwhile.
    linkSync(staged, path);
    syncDirectory(directory);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Completes a creation that is still running, or was interrupted, after the final name was given. */
function removeStagingLinks(directory: string, main: Stats): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(stagingPrefix)) continue;
    const staged = join(directory, entry.name, databaseFile);
    const info = find(staged);
    if (info?.ino === main.ino && info.dev === main.dev) rmSync(staged, { force: true });
  }
}

/** Like SQLite, tolerates file systems that cannot sync a directory. */
function syncDirectory(directory: string): void {
  const handle = openSync(directory, 'r');
  try {
    fsyncSync(handle);
  } catch {
    // The database itself is already on disk.
  } finally {
    closeSync(handle);
  }
}
