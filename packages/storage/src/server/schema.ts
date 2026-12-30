import type { ServerDriver } from './address.js';

// These values identify existing data, so they must not change. Increase the
// version whenever stored data changes its meaning: a database with another
// version is refused and left alone.
export const markerTable = 'sacty_v2_store';
export const markerProduct = 'sacty-v2';
export const schemaVersion = 2;

export interface Definition {
  /** The table that the statement creates. Undefined for indexes and rows. */
  readonly table?: string;
  readonly sql: string;
}

const lastDefinitions: readonly Definition[] = [
  { sql: `INSERT INTO ${markerTable}(id,product) VALUES(1,'${markerProduct}')` },
];

const postgres: readonly Definition[] = [
  { table: markerTable, sql: `CREATE TABLE ${markerTable} (id INT PRIMARY KEY, product TEXT NOT NULL)` },
  {
    table: 'tasks',
    sql: `CREATE TABLE tasks (
      id TEXT PRIMARY KEY, request_key TEXT COLLATE "C" UNIQUE NOT NULL, input_hash TEXT NOT NULL,
      state TEXT NOT NULL, rev BIGINT NOT NULL, attempts INT NOT NULL,
      created BIGINT NOT NULL, updated BIGINT NOT NULL, body TEXT NOT NULL)`,
  },
  { sql: 'CREATE INDEX tasks_updated ON tasks(updated,id)' },
  { sql: 'CREATE INDEX tasks_execution ON tasks(state,updated,id)' },
  {
    table: 'events',
    sql: `CREATE TABLE events (
      task TEXT NOT NULL REFERENCES tasks(id), rev BIGINT NOT NULL, at BIGINT NOT NULL,
      kind TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(task,rev))`,
  },
  {
    table: 'page_slots',
    sql: 'CREATE TABLE page_slots (slot_key TEXT PRIMARY KEY, rev BIGINT NOT NULL, body TEXT NOT NULL)',
  },
  {
    table: 'objects',
    sql: `CREATE TABLE objects (
      task TEXT NOT NULL REFERENCES tasks(id), name TEXT NOT NULL, data BYTEA NOT NULL,
      PRIMARY KEY(task,name))`,
  },
  { sql: 'CREATE INDEX objects_by_name ON objects(name,task)' },
  {
    table: 'scheduler',
    sql: `CREATE TABLE scheduler (
      id INT PRIMARY KEY, holder TEXT NOT NULL, expires BIGINT NOT NULL, schema_version INT NOT NULL)`,
  },
  { sql: `INSERT INTO scheduler(id,holder,expires,schema_version) VALUES(1,'',0,${schemaVersion})` },
  ...lastDefinitions,
];

// MySQL commits at every CREATE TABLE. The comment tells our tables from others
// after an interruption, and indexes belong to the statement of their table so
// that they cannot be left out.
const options = `ENGINE=InnoDB COMMENT='${markerProduct}'`;

const mysql: readonly Definition[] = [
  {
    table: markerTable,
    sql: `CREATE TABLE ${markerTable} (id INT PRIMARY KEY, product VARCHAR(32) NOT NULL) ${options}`,
  },
  {
    table: 'tasks',
    sql: `CREATE TABLE tasks (
      id VARBINARY(128) PRIMARY KEY, request_key VARBINARY(768) UNIQUE NOT NULL, input_hash VARBINARY(128) NOT NULL,
      state VARBINARY(64) NOT NULL, rev BIGINT NOT NULL, attempts INT NOT NULL,
      created BIGINT NOT NULL, updated BIGINT NOT NULL, body LONGTEXT CHARACTER SET utf8mb4 NOT NULL,
      INDEX tasks_updated(updated,id), INDEX tasks_execution(state,updated,id)) ${options}`,
  },
  {
    table: 'events',
    sql: `CREATE TABLE events (
      task VARBINARY(128) NOT NULL, rev BIGINT NOT NULL, at BIGINT NOT NULL, kind VARBINARY(128) NOT NULL,
      detail LONGTEXT CHARACTER SET utf8mb4 NOT NULL,
      PRIMARY KEY(task,rev), FOREIGN KEY(task) REFERENCES tasks(id)) ${options}`,
  },
  {
    table: 'page_slots',
    sql: `CREATE TABLE page_slots (
      slot_key VARBINARY(64) PRIMARY KEY, rev BIGINT NOT NULL, body LONGTEXT CHARACTER SET utf8mb4 NOT NULL) ${options}`,
  },
  {
    table: 'objects',
    sql: `CREATE TABLE objects (
      task VARBINARY(128) NOT NULL, name VARBINARY(768) NOT NULL, data LONGBLOB NOT NULL,
      PRIMARY KEY(task,name), INDEX objects_by_name(name,task), FOREIGN KEY(task) REFERENCES tasks(id)) ${options}`,
  },
  {
    table: 'scheduler',
    sql: `CREATE TABLE scheduler (
      id INT PRIMARY KEY, holder VARBINARY(64) NOT NULL, expires BIGINT NOT NULL, schema_version INT NOT NULL) ${options}`,
  },
  {
    sql: `INSERT INTO scheduler(id,holder,expires,schema_version) VALUES(1,'',0,${schemaVersion})
      ON DUPLICATE KEY UPDATE id=1`,
  },
  ...lastDefinitions,
];

/**
 * Starts with the marker table and ends with its row, which declares that
 * everything in between exists.
 */
export const definitions: Record<ServerDriver, readonly Definition[]> = { postgres, mysql };

/** Milliseconds since the Unix epoch by the clock of the server, which all hosts share. */
export const clock: Record<ServerDriver, string> = {
  postgres: 'CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS BIGINT)',
  mysql: "(TIMESTAMPDIFF(MICROSECOND,'1970-01-01',UTC_TIMESTAMP(3)) DIV 1000)",
};
