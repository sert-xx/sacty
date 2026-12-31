import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { StoreError } from '@sacty/contracts/store';

import { drive, DuplicateError, type Database, type Result, type Script, type Statement } from '../sql.js';
import { openJournal, prepareDirectory } from './journal-file.js';

const busy = 5;
const primaryKeyViolation = 1555;
const uniqueViolation = 2067;

/** The journal of a single host. Several processes and connections may use it at the same time. */
export class LocalDatabase implements Database {
  readonly shared = false;
  readonly #directory: string;
  readonly #db: DatabaseSync;

  constructor(directory: string, existing = false) {
    this.#directory = prepareDirectory(directory, existing);
    this.#db = openJournal(this.#directory, existing);
  }

  async read<T>(script: Script<T>): Promise<T> {
    return drive(script, (statement) => this.#execute(statement));
  }

  /** Contains no await, so that no other connection of this process waits for an open transaction. */
  async transaction<T>(script: Script<T>): Promise<T> {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = drive(script, (statement) => this.#execute(statement));
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      // After some errors, such as a full disk, SQLite has already rolled back.
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** The operating system releases the lock when the process ends, however it ends. */
  async withLease<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const lock = lockScheduler(join(this.#directory, 'scheduler.lock'));
    try {
      return await work(signal);
    } finally {
      lock.close();
    }
  }

  async close(): Promise<void> {
    if (this.#db.isOpen) this.#db.close();
  }

  #execute({ sql, values }: Statement): Result {
    try {
      const statement = this.#db.prepare(sql);
      if (sql.startsWith('SELECT')) return { rows: statement.all(...values), changes: 0 };
      return { rows: [], changes: Number(statement.run(...values).changes) };
    } catch (error) {
      const code = errorCode(error);
      if (code === primaryKeyViolation || code === uniqueViolation) throw new DuplicateError();
      throw error;
    }
  }
}

/**
 * Node has no function to lock a file, but SQLite does it. The transaction
 * stays open without a change, so the file stays empty.
 */
function lockScheduler(path: string): DatabaseSync {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info !== undefined && (!info.isFile() || info.nlink > 1)) throw new StoreError('storage');
  const lock = new DatabaseSync(path);
  try {
    lock.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE;');
    return lock;
  } catch (error) {
    lock.close();
    // The lower byte is the primary code. The others tell variants apart.
    if (((errorCode(error) ?? 0) & 0xff) === busy) throw new StoreError('lease');
    throw error;
  }
}

function errorCode(error: unknown): number | undefined {
  if (error instanceof Error && 'errcode' in error && typeof error.errcode === 'number') return error.errcode;
  return undefined;
}
