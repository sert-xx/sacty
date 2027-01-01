import { isStoreError, StoreError } from '@sacty/contracts/store';

import { atomically, integer, run, text, type Script } from '../sql.js';
import type { ServerDriver } from './address.js';
import { definitions, markerProduct, markerTable, schemaVersion } from './schema.js';

/** A table, view, sequence or foreign table that already exists. */
export interface Relation {
  readonly schema: string;
  readonly name: string;
  readonly comment: string;
  readonly table: boolean;
}

interface Inspection {
  /** Where names without a schema are created. */
  readonly schema: string;
  readonly tables: ReadonlySet<string>;
  /** False until the first start has created everything. */
  readonly ready: boolean;
}

const currentSchema: Record<ServerDriver, string> = {
  postgres: 'SELECT current_schema() AS schema_name',
  mysql: 'SELECT DATABASE() AS schema_name',
};

// The whole database is listed, not only what search_path makes visible.
// Objects that belong to an installed extension are not application data.
const listing: Record<ServerDriver, string> = {
  postgres: `SELECT n.nspname::text AS schema_name, c.relname::text AS relation_name, '' AS note,
      CASE WHEN c.relkind IN ('r','p') THEN 1 ELSE 0 END AS is_table
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','v','m','f','S')
      AND n.nspname<>'information_schema' AND n.nspname !~ '^pg_'
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid='pg_catalog.pg_class'::pg_catalog.regclass AND d.objid=c.oid AND d.deptype='e')`,
  mysql: `SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS relation_name, COALESCE(TABLE_COMMENT,'') AS note,
      CASE WHEN TABLE_TYPE='BASE TABLE' THEN 1 ELSE 0 END AS is_table
    FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()`,
};

/**
 * Creates the journal in an empty database, or accepts one of this version.
 * Anything else is refused without a change. Returns the schema in use.
 */
export function* initialize(driver: ServerDriver): Script<string> {
  try {
    const { ready, schema } = yield* inspect(driver);
    if (ready) return schema;
  } catch (error) {
    // Refuse only under the lock. Another process may be creating the tables
    // right now, and MySQL shows them one at a time.
    if (!isStoreError(error, 'storage')) throw error;
  }
  return yield* exclusively(driver, create(driver));
}

/** Like `initialize`, but only reads. Without a complete journal, there is nothing to look at. */
export function* requireJournal(driver: ServerDriver): Script<string> {
  const { ready, schema } = yield* inspect(driver);
  if (!ready) throw new StoreError('absent');
  return schema;
}

/** Only reads. Refuses everything but an empty database, this version, and its interrupted first start. */
export function* inspect(driver: ServerDriver): Script<Inspection> {
  const [current] = (yield* run(currentSchema[driver])).rows;
  // PostgreSQL has none if search_path names only schemas that do not exist.
  if (current.schema_name === null) throw new StoreError('database');
  const schema = text(current, 'schema_name');
  const relations = (yield* run(listing[driver])).rows.map((row): Relation => ({
    schema: text(row, 'schema_name'),
    name: text(row, 'relation_name'),
    comment: text(row, 'note'),
    table: integer(row, 'is_table') === 1,
  }));
  const tables = recognize(schema, relations);
  if (relations.length === 0) return { schema, tables, ready: false };

  const [marker] = (yield* run(`SELECT product FROM ${markerTable} WHERE id=1`)).rows;
  if (marker === undefined) {
    if (!isInterrupted(relations)) throw new StoreError('storage');
    return { schema, tables, ready: false };
  }
  const complete = definitions[driver].every(({ table }) => table === undefined || tables.has(table));
  if (text(marker, 'product') !== markerProduct || !complete) throw new StoreError('storage');
  const [scheduler] = (yield* run('SELECT schema_version FROM scheduler WHERE id=1')).rows;
  if (scheduler === undefined || integer(scheduler, 'schema_version') !== schemaVersion) {
    throw new StoreError('storage');
  }
  return { schema, tables, ready: true };
}

/**
 * Accepts an empty database, or one marker in the schema in use. A marker
 * elsewhere means that this connection would miss the existing journal.
 */
export function recognize(schema: string, relations: readonly Relation[]): Set<string> {
  const markers = relations.filter(({ name }) => name === markerTable);
  const tables = new Set(relations.filter((r) => r.table && r.schema === schema).map(({ name }) => name));
  if (relations.length > 0 && (markers.length !== 1 || !tables.has(markerTable))) {
    throw new StoreError('storage');
  }
  return tables;
}

/**
 * Recognizes a first start that MySQL has committed only in part. PostgreSQL
 * creates everything in one transaction and never gets into this state.
 */
export function isInterrupted(relations: readonly Relation[]): boolean {
  return relations.every(({ comment }) => comment === markerProduct);
}

/** There is no IF NOT EXISTS: a table that has appeared since the inspection must not be adopted. */
function* create(driver: ServerDriver): Script<string> {
  // Another process may have created everything while this one waited for the lock.
  const { ready, schema, tables } = yield* inspect(driver);
  if (ready) return schema;
  for (const { table, sql } of definitions[driver]) {
    if (table === undefined || !tables.has(table)) yield* run(sql);
  }
  return schema;
}

/** The lock is held for the first start only, never while tasks are processed. */
function exclusively<T>(driver: ServerDriver, script: Script<T>): Script<T> {
  return driver === 'postgres' ? atomically(lockedPostgres(script)) : lockedMysql(script);
}

function* lockedPostgres<T>(script: Script<T>): Script<T> {
  yield* run("SET LOCAL lock_timeout='15s'");
  // An arbitrary number, released at the end of the transaction.
  yield* run('SELECT pg_advisory_xact_lock(5839201746318)');
  return yield* script;
}

function* lockedMysql<T>(script: Script<T>): Script<T> {
  // The lock belongs to the whole server, so its name contains the database.
  const name = `CONCAT('${markerProduct}.',LEFT(SHA2(DATABASE(),256),48))`;
  const [lock] = (yield* run(`SELECT GET_LOCK(${name},15) AS acquired`)).rows;
  if (lock.acquired !== 1) throw new StoreError('database');
  try {
    return yield* script;
  } finally {
    yield* run(`SELECT RELEASE_LOCK(${name}) AS released`);
  }
}
