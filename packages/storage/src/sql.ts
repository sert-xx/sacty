import { StoreError } from '@sacty/contracts/store';

export type Value = string | number | Uint8Array | null;

export interface Statement {
  /** Fixed text with `?` as the only placeholder. Values never become part of it. */
  readonly sql: string;
  readonly values: readonly Value[];
}

export type Row = Readonly<Record<string, unknown>>;

export interface Result {
  readonly rows: readonly Row[];
  readonly changes: number;
}

/**
 * Statements and the decisions between them, independent of how they are
 * executed. SQLite has to finish a transaction without returning to the event
 * loop: a second connection in this process would block the thread while it
 * waits, and the first one could never commit. Servers are awaited instead.
 */
export type Script<T> = Generator<Statement, T, Result>;

/** Thrown into a script when a statement violates a primary or unique key. */
export class DuplicateError extends Error {}

/** Where scripts are executed. Each call uses one connection for the entire script. */
export interface Database {
  readonly shared: boolean;
  read<T>(script: Script<T>): Promise<T>;
  /** Commits if the script returns, and rolls back if it throws. */
  transaction<T>(script: Script<T>): Promise<T>;
  withLease<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function* run(sql: string, ...values: Value[]): Script<Result> {
  return yield { sql, values };
}

export function drive<T>(script: Script<T>, execute: (statement: Statement) => Result): T {
  let step = script.next();
  while (!step.done) {
    let result: Result;
    try {
      result = execute(step.value);
    } catch (error) {
      step = script.throw(error);
      continue;
    }
    step = script.next(result);
  }
  return step.value;
}

export async function driveAsync<T>(
  script: Script<T>,
  execute: (statement: Statement) => Promise<Result>,
): Promise<T> {
  let step = script.next();
  while (!step.done) {
    let result: Result;
    try {
      result = await execute(step.value);
    } catch (error) {
      step = script.throw(error);
      continue;
    }
    step = script.next(result);
  }
  return step.value;
}

/** For servers. SQLite needs to know whether it has already rolled back by itself. */
export function* atomically<T>(script: Script<T>): Script<T> {
  yield* run('BEGIN');
  try {
    const result = yield* script;
    yield* run('COMMIT');
    return result;
  } catch (error) {
    yield* run('ROLLBACK');
    throw error;
  }
}

/** Binary columns of MySQL hold text that must be compared byte by byte. */
export function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return asBuffer(value).toString('utf8');
  throw new StoreError('damaged');
}

/** PostgreSQL returns 64-bit integers as strings. */
export function integer(row: Row, column: string): number {
  const value = row[column];
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number === 'number' && Number.isSafeInteger(number)) return number;
  throw new StoreError('damaged');
}

export function bytes(row: Row, column: string): Uint8Array {
  const value = row[column];
  if (value instanceof Uint8Array) return value;
  throw new StoreError('damaged');
}

/** The drivers for PostgreSQL and MySQL expect a Buffer. This one shares the memory. */
export function asBuffer(data: Uint8Array): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

export function asParameter(value: Value): string | number | Buffer | null {
  return value instanceof Uint8Array ? asBuffer(value) : value;
}
