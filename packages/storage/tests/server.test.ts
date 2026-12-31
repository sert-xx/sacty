import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { openStore } from '../src/index.js';
import { parseAddress, type ServerDriver } from '../src/server/address.js';
import type { Connection } from '../src/server/database.js';
import { MysqlPool } from '../src/server/mysql.js';
import { PostgresPool } from '../src/server/postgres.js';
import { definitions, markerProduct, markerTable, schemaVersion } from '../src/server/schema.js';
import { integer, type Row, type Value } from '../src/sql.js';
import { checkJournal } from './journal-behavior.js';
import { sampleDraft } from './support.js';

// Each run needs an empty, disposable database on this host. Never use the
// variables of an application or the defaults of a developer here.
const servers: [ServerDriver, string | undefined][] = [
  ['postgres', process.env.SACTY_TEST_POSTGRES_URL],
  ['mysql', process.env.SACTY_TEST_MYSQL_URL],
];

const created = { kind: 'created', detail: '' };
const { signal } = new AbortController();

const relations: Record<ServerDriver, string> = {
  postgres: `SELECT table_schema||'.'||table_name AS name FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1`,
  mysql: 'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() ORDER BY 1',
};

/** Sends statements directly, past everything that is being tested. */
type Send = (...statements: string[]) => Promise<readonly Row[]>;

function connect(t: TestContext, driver: ServerDriver, dsn: string): Send {
  const address = parseAddress(driver, dsn);
  assert(
    address.host === '127.0.0.1' && address.database.includes('test'),
    'a local test database is required',
  );
  const pool = driver === 'postgres' ? new PostgresPool(address) : new MysqlPool(address);
  t.after(() => pool.close());
  return async (...statements) => {
    const connection = await pool.connect();
    try {
      let rows: readonly Row[] = [];
      for (const sql of statements) ({ rows } = await connection.execute({ sql, values: [] }));
      return rows;
    } finally {
      connection.release(false);
    }
  };
}

for (const [driver, dsn] of servers) {
  const skip = dsn ? false : `SACTY_TEST_${driver.toUpperCase()}_URL is not set`;
  test(`${driver} keeps the journal`, { skip, timeout: 120_000 }, async (t) => {
    assert(dsn);
    const send = connect(t, driver, dsn);
    const open = () => openStore({ driver, dsn });
    const refuse = () => assert.rejects(open(), { code: 'storage' });
    assert.deepEqual(await send(relations[driver]), [], 'an empty test database is required');

    await t.test('refuses the data of others without a change', () => checkRefusals(driver, send, refuse));
    await t.test('a look at an existing journal never creates one', async () => {
      const before = await send(relations[driver]);
      await assert.rejects(openStore({ driver, dsn, existing: true }), { code: 'absent' });
      assert.deepEqual(await send(relations[driver]), before);
    });
    await t.test('processes that start together create one journal', async () => {
      const stores = await Promise.all(Array.from({ length: 4 }, open));
      await Promise.all(stores.map((store) => store.close()));
      const tables = definitions[driver].flatMap(({ table }) => table ?? []);
      assert.equal((await send(relations[driver])).length, tables.length);
    });
    await t.test('refuses another version or an incomplete journal', () => checkIdentity(send, refuse));
    await checkJournal(t, open);
    await t.test('a host that has lost the lease cannot save', async () => {
      const [a, b] = await Promise.all([open(), open()]);
      try {
        const task = await a.save(sampleDraft('leased'), created);
        await a.withLease(signal, async () => {
          await assert.rejects(
            b.withLease(signal, () => assert.fail('two holders')),
            { code: 'lease' },
          );
          await send('UPDATE scheduler SET expires=0 WHERE id=1');
          await b.withLease(signal, async () => {
            await assert.rejects(a.save(task, created), { code: 'lease' });
            assert.equal((await b.save(task, created)).revision, 2);
          });
        });
        await b.withLease(signal, () => Promise.resolve());
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });
    if (driver === 'postgres') {
      await t.test('a new schema does not redirect connections', async () => {
        const store = await open();
        const [{ name }] = await send('SELECT quote_ident(current_user) AS name');
        await send(`CREATE SCHEMA ${name}`, `CREATE TABLE ${name}.tasks (id INT PRIMARY KEY)`);
        try {
          await refuse();
          // More than the one connection that has inspected the database.
          await Promise.all(Array.from({ length: 6 }, () => store.get('leased')));
        } finally {
          await send(`DROP TABLE ${name}.tasks`, `DROP SCHEMA ${name}`);
          await store.close();
        }
      });
    } else {
      await t.test('a login does not need a password that the server has cached', async () => {
        const password = parseAddress(driver, dsn).password.replace(/[\\']/g, String.raw`\$&`);
        // The same password again removes it from the cache, as a restart of the server does.
        await send(`ALTER USER USER() IDENTIFIED BY '${password}'`);
        const store = await open();
        await store.close();
        const [{ Value: cipher }] = await send("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
        assert(cipher, 'the connection is not encrypted');
      });
      await t.test('sends what fits, refuses what does not, and keeps the connection', async () => {
        const pool = new MysqlPool(parseAddress(driver, dsn));
        try {
          const connection = await pool.connect();
          const limit = await ask(connection, 'size', 'SELECT @@max_allowed_packet AS size');
          // The largest value that is sent. The server has to take it with all headers.
          assert.equal(await received(connection, limit - 1024), limit - 1024);
          // The server would take some of these and hang up at others.
          for (const room of [1023, 129, 128, 127, 24, 1, 0]) {
            await assert.rejects(received(connection, limit - room), { code: 'too_large' });
          }
          assert.equal(await received(connection, 1), 1);
          connection.release(false);
        } finally {
          await pool.close();
        }
      });
      await t.test('asks every connection for its own limit, but only once', async () => {
        const pool = new MysqlPool(parseAddress(driver, dsn));
        try {
          const first = await pool.connect();
          const second = await pool.connect();
          assert.deepEqual([await questions(first), await questions(second)], [1, 1]);
          first.release(false);
          // The second one is still in use, so this is the first one again.
          const again = await pool.connect();
          assert.equal(await questions(again), 0);
          again.release(false);
          second.release(false);
        } finally {
          await pool.close();
        }
      });
    }
  });
}

async function ask(connection: Connection, column: string, sql: string, ...values: Value[]): Promise<number> {
  return integer((await connection.execute({ sql, values })).rows[0], column);
}

function received(connection: Connection, size: number): Promise<number> {
  return ask(connection, 'size', 'SELECT LENGTH(?) AS size', new Uint8Array(size));
}

/** The queries that a large value needs in addition to those of a small one, as MySQL counts them. */
async function questions(connection: Connection): Promise<number> {
  const queries = () => ask(connection, 'Value', "SHOW SESSION STATUS LIKE 'Com_select'");
  const start = await queries();
  await received(connection, 1);
  const middle = await queries();
  await received(connection, 64 * 1024);
  return (await queries()) - middle - (middle - start);
}

interface Trial {
  setup: string[];
  /** Has to return the same rows after the refusal. */
  query: string;
  remove: string[];
}

async function checkRefusals(driver: ServerDriver, send: Send, refuse: () => Promise<void>): Promise<void> {
  const trials: Trial[] = [
    {
      setup: ['CREATE TABLE notes (id INT PRIMARY KEY)', 'INSERT INTO notes VALUES(7)'],
      query: 'SELECT id FROM notes',
      remove: ['DROP TABLE notes'],
    },
    {
      setup: ['CREATE TABLE tasks (id INT PRIMARY KEY, title VARCHAR(20))', "INSERT INTO tasks VALUES(7,'x')"],
      query: 'SELECT id,title FROM tasks',
      remove: ['DROP TABLE tasks'],
    },
    {
      setup: ['CREATE VIEW summary AS SELECT 7 AS n'],
      query: 'SELECT n FROM summary',
      remove: ['DROP VIEW summary'],
    },
    {
      setup: [`CREATE TABLE ${markerTable} (id INT PRIMARY KEY, product VARCHAR(32) NOT NULL)`],
      query: `SELECT id FROM ${markerTable}`,
      remove: [`DROP TABLE ${markerTable}`],
    },
  ];
  if (driver === 'postgres') {
    trials.push({
      setup: ['CREATE SCHEMA other', 'CREATE TABLE other.tasks (id INT)', 'INSERT INTO other.tasks VALUES(7)'],
      query: 'SELECT id FROM other.tasks',
      remove: ['DROP TABLE other.tasks', 'DROP SCHEMA other'],
    });
  } else {
    // MySQL has committed these, but the process ended before the rest. Our
    // tables stay, so that the next start has to complete them.
    trials.push({
      setup: [
        ...definitions.mysql.slice(0, 3).map(({ sql }) => sql),
        'CREATE TABLE notes (id INT PRIMARY KEY)',
      ],
      query: 'SELECT id FROM notes',
      remove: ['DROP TABLE notes'],
    });
  }
  for (const { setup, query, remove } of trials) {
    await send(...setup);
    const before = [await send(query), await send(relations[driver])];
    await refuse();
    assert.deepEqual([await send(query), await send(relations[driver])], before);
    await send(...remove);
  }
}

async function checkIdentity(send: Send, refuse: () => Promise<void>): Promise<void> {
  const version = 'SELECT schema_version FROM scheduler WHERE id=1';
  for (const other of [schemaVersion - 1, schemaVersion + 1]) {
    await send(`UPDATE scheduler SET schema_version=${other} WHERE id=1`);
    await refuse();
    assert.deepEqual(
      (await send(version)).map((row) => row.schema_version),
      [other],
    );
  }
  await send(`UPDATE scheduler SET schema_version=${schemaVersion} WHERE id=1`);
  await send('ALTER TABLE page_slots RENAME TO page_slots_away');
  await refuse();
  await send('ALTER TABLE page_slots_away RENAME TO page_slots');
  await send(`UPDATE ${markerTable} SET product='other' WHERE id=1`);
  await refuse();
  await send(`UPDATE ${markerTable} SET product='${markerProduct}' WHERE id=1`);
}
