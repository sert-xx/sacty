import { AsyncLocalStorage } from 'node:async_hooks';

import { StoreError } from '@sacty/contracts/store';

import {
  atomically,
  driveAsync,
  DuplicateError,
  type Database,
  type Result,
  type Script,
  type Statement,
} from '../sql.js';
import type { ServerDriver } from './address.js';
import { holdLease, requireLease } from './lease.js';

/** One connection, used by one script at a time. */
export interface Connection {
  /**
   * Rejects with a DuplicateError if a key exists, with a StoreError `too_large`
   * if the statement was not sent because of its size, and with the error of the
   * driver otherwise.
   */
  execute(statement: Statement): Promise<Result>;
  /** A connection in an unknown state must not be used again. */
  release(broken: boolean): void;
}

export interface Pool {
  connect(): Promise<Connection>;
  close(): Promise<void>;
}

/** A journal that several hosts share. */
export class ServerDatabase implements Database {
  readonly shared = true;
  readonly #driver: ServerDriver;
  readonly #pool: Pool;
  /** Reaches everything that the work of a lease starts, and nothing else in this process. */
  readonly #holder = new AsyncLocalStorage<string>();
  #closing: Promise<void> | undefined;

  constructor(driver: ServerDriver, pool: Pool) {
    this.#driver = driver;
    this.#pool = pool;
  }

  async read<T>(script: Script<T>): Promise<T> {
    let connection: Connection | undefined;
    let usable = false;
    try {
      const current = await this.#pool.connect();
      connection = current;
      const result = await driveAsync(script, (statement) => current.execute(statement));
      usable = true;
      return result;
    } catch (error) {
      // Our own errors leave a known state: the script has rolled back, or it was no transaction.
      usable = error instanceof StoreError || error instanceof DuplicateError;
      if (usable) throw error;
      // The message of a driver may contain the connection string or stored data.
      throw new StoreError('database');
    } finally {
      connection?.release(!usable);
    }
  }

  transaction<T>(script: Script<T>): Promise<T> {
    const holder = this.#holder.getStore();
    return this.read(atomically(holder === undefined ? script : fenced(this.#driver, holder, script)));
  }

  withLease<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return holdLease(
      this.#driver,
      (script) => this.read(script),
      signal,
      (active, holder) => this.#holder.run(holder, () => work(active)),
    );
  }

  close(): Promise<void> {
    this.#closing ??= this.#pool.close();
    return this.#closing;
  }
}

/** Checks the lease last. A long upload must not lock the row that the renewals need. */
function* fenced<T>(driver: ServerDriver, holder: string, script: Script<T>): Script<T> {
  const result = yield* script;
  yield* requireLease(driver, holder);
  return result;
}
