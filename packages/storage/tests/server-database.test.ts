import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';

import { StoreError } from '@sacty/contracts/store';

import { parseAddress } from '../src/server/address.js';
import { ServerDatabase, type Connection, type Pool } from '../src/server/database.js';
import { PostgresPool } from '../src/server/postgres.js';
import { DuplicateError, run, type Result, type Row, type Statement } from '../src/sql.js';
import { SqlStore } from '../src/store.js';
import { sampleDraft, sampleProposal, sampleTask } from './support.js';

const created = { kind: 'created', detail: '' };

/** Records what is sent. An answer is an error, or the part of the result that matters. */
class RecordingPool implements Pool {
  readonly statements: string[] = [];
  readonly broken: boolean[] = [];
  readonly #answer: (statement: Statement) => Partial<Result> | Error | undefined;

  constructor(answer: (statement: Statement) => Partial<Result> | Error | undefined) {
    this.#answer = answer;
  }

  async connect(): Promise<Connection> {
    return {
      execute: async (statement) => {
        this.statements.push(statement.sql.split(/[\s(]/, 3).join(' '));
        const answer = this.#answer(statement);
        if (answer instanceof Error) throw answer;
        return { rows: [], changes: 1, ...answer };
      },
      release: (broken) => void this.broken.push(broken),
    };
  }

  async close(): Promise<void> {}
}

/** Answers like a server with one lease, which the test can take away. */
class Lease {
  holder = '';
  renewable = true;

  answer({ sql, values }: Statement): Partial<Result> | undefined {
    if (sql.startsWith('UPDATE scheduler SET holder=?')) {
      if (this.holder !== '') return { changes: 0 };
      this.holder = String(values[0]);
    }
    if (sql.startsWith("UPDATE scheduler SET holder=''") && this.holder === values[0]) this.holder = '';
    if (sql.startsWith('UPDATE scheduler SET expires')) return { changes: this.renewable ? 1 : 0 };
    if (sql.startsWith('SELECT holder')) return { rows: [{ holder: this.holder }] };
    return undefined;
  }
}

function storedTask(input_hash: string): Row {
  // MySQL returns binary columns, and PostgreSQL returns strings for 64-bit integers.
  return {
    id: Buffer.from('winner'),
    request_key: Buffer.from('key-task'),
    input_hash,
    state: 'running',
    rev: '3',
    created: '1700000000000',
    updated: 1_700_000_000_001,
    body: JSON.stringify(sampleTask()),
  };
}

test('PGOPTIONS changes nothing that PostgreSQL receives', async (t) => {
  const { PGOPTIONS } = process.env;
  t.after(() => {
    if (PGOPTIONS === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = PGOPTIONS;
  });
  // Keeps the first message of each connection and hangs up.
  const received: string[] = [];
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (data) => {
      received.push(data.toString('latin1'));
      socket.destroy();
    });
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const connect = async () => {
    const pool = new PostgresPool(parseAddress('postgres', `postgres://someone@127.0.0.1:${port}/journal`));
    await assert.rejects(pool.connect());
    await pool.close();
  };

  delete process.env.PGOPTIONS;
  await connect();
  const elsewhere = '-c search_path=elsewhere';
  process.env.PGOPTIONS = elsewhere;
  await connect();

  assert.equal(received.length, 2);
  assert(received[0].includes('\0database\0journal\0'), 'not a startup message');
  assert.equal(received[1], received[0]);
  // Other parts of the process still see it.
  assert.equal(process.env.PGOPTIONS, elsewhere);
});

test('an error of the driver stays private and its connection is not used again', async () => {
  const pool = new RecordingPool(({ sql }) =>
    sql.startsWith('INSERT') ? new Error('SENSITIVE connection string') : undefined,
  );
  const db = new ServerDatabase('postgres', pool);
  await assert.rejects(db.transaction(run('INSERT INTO tasks VALUES(1)')), (error: Error) => {
    assert.equal('code' in error && error.code, 'database');
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(String(error.stack), /SENSITIVE/);
    return true;
  });
  assert.deepEqual(pool.statements, ['BEGIN', 'INSERT INTO tasks', 'ROLLBACK']);
  assert.deepEqual(pool.broken, [true]);
});

test('a stale revision is rolled back and the connection stays in use', async () => {
  const pool = new RecordingPool(({ sql }) => (sql.startsWith('UPDATE') ? { changes: 0 } : undefined));
  const store = new SqlStore(new ServerDatabase('mysql', pool));
  await assert.rejects(store.save(sampleDraft('task', { revision: 1 }), created), { code: 'conflict' });
  assert.deepEqual(pool.statements, ['BEGIN', 'UPDATE tasks SET', 'ROLLBACK']);
  assert.deepEqual(pool.broken, [false]);
});

test('an object that is too large is rolled back, unless the connection is lost', async () => {
  const objects = [{ name: 'base', data: new Uint8Array(1) }];
  const save = async (code: string, rollback?: Error) => {
    const pool = new RecordingPool(({ sql }) => {
      if (sql.startsWith('INSERT INTO objects')) return new StoreError('too_large');
      return sql === 'ROLLBACK' ? rollback : undefined;
    });
    const store = new SqlStore(new ServerDatabase('mysql', pool));
    await assert.rejects(store.save(sampleDraft('task'), created, objects), { code });
    assert.deepEqual(pool.statements.slice(-2), ['INSERT INTO objects', 'ROLLBACK']);
    return pool.broken;
  };
  assert.deepEqual(await save('too_large'), [false]);
  assert.deepEqual(await save('database', new Error('lost')), [true]);
});

test('the loser of a simultaneous creation receives the task of the winner', async () => {
  const save = (winner: Row | undefined) => {
    let committed = false;
    const pool = new RecordingPool(({ sql }) => {
      if (sql.startsWith('INSERT INTO tasks')) {
        committed = true;
        return new DuplicateError();
      }
      return { rows: committed && winner !== undefined ? [winner] : [] };
    });
    return new SqlStore(new ServerDatabase('mysql', pool)).save(sampleDraft('task'), created);
  };
  const result = await save(storedTask('hash'));
  assert.deepEqual([result.id, result.key, result.revision], ['winner', 'key-task', 3]);
  assert.deepEqual([result.created, result.updated], [1_700_000_000_000, 1_700_000_000_001]);
  await assert.rejects(save(storedTask('different')), { code: 'key' });
  // The key is free, so the id must belong to another request.
  await assert.rejects(save(undefined), { code: 'conflict' });
});

test('people who confirm a change at the same moment on two hosts are both recorded', async () => {
  const other = sampleProposal('a'.repeat(24), 'user-1', 1);
  const own = sampleProposal(other.reference, 'user-2', 2);
  const stored: Row[] = [];
  const written: unknown[] = [];
  const pool = new RecordingPool(({ sql, values }) => {
    if (sql.startsWith('INSERT INTO page_slots')) {
      // The other host has committed since the row was looked for.
      stored.push({ rev: '1', body: JSON.stringify({ proposal_records: [other] }) });
      return new DuplicateError();
    }
    if (sql.startsWith('UPDATE page_slots')) written.push(JSON.parse(String(values[0])));
    return sql.startsWith('SELECT') ? { rows: stored } : undefined;
  });
  await new SqlStore(new ServerDatabase('postgres', pool)).proposalRecords.keep(own);
  assert.deepEqual(written, [{ proposal_records: [other, own] }]);
  assert.deepEqual(pool.statements, [
    ...['BEGIN', 'SELECT rev,body FROM', 'INSERT INTO page_slots', 'ROLLBACK'],
    ...['BEGIN', 'SELECT rev,body FROM', 'UPDATE page_slots SET', 'COMMIT'],
  ]);
  assert.deepEqual(pool.broken, [false, false]);
});

test('a person who cannot be recorded is reported', async () => {
  const keep = async (answer: Partial<Result> | Error, code: string) => {
    const pool = new RecordingPool(({ sql }) => (sql.startsWith('INSERT') ? answer : undefined));
    const store = new SqlStore(new ServerDatabase('mysql', pool));
    await assert.rejects(store.proposalRecords.keep(sampleProposal('a'.repeat(24), 'user-1', 1)), { code });
    assert.ok(!pool.statements.includes('COMMIT'));
    return pool.statements.filter((statement) => statement === 'BEGIN').length;
  };
  assert.equal(await keep(new Error('lost'), 'database'), 1);
  // It must not go on for ever, whatever the database answers.
  assert.equal(await keep(new DuplicateError(), 'conflict'), 10);
});

test('only the saves of the lease holder depend on the lease', async () => {
  const lease = new Lease();
  const pool = new RecordingPool((statement) => lease.answer(statement));
  const db = new ServerDatabase('postgres', pool);
  const { signal } = new AbortController();
  const change = () => db.transaction(run('UPDATE tasks SET rev=1'));
  const outside = Promise.withResolvers<void>();
  const inside = Promise.withResolvers<void>();

  const running = db.withLease(signal, async () => {
    pool.statements.length = 0;
    await change();
    assert.deepEqual(pool.statements, ['BEGIN', 'UPDATE tasks SET', 'SELECT holder FROM', 'COMMIT']);
    inside.resolve();
    await outside.promise;

    lease.holder = 'another host';
    pool.statements.length = 0;
    await assert.rejects(change(), { code: 'lease' });
    assert.deepEqual(pool.statements.at(-1), 'ROLLBACK');
    return 'done';
  });
  await inside.promise;
  await assert.rejects(
    db.withLease(signal, () => assert.fail('two holders')),
    { code: 'lease' },
  );
  pool.statements.length = 0;
  await change();
  assert.deepEqual(pool.statements, ['BEGIN', 'UPDATE tasks SET', 'COMMIT']);
  outside.resolve();
  assert.equal(await running, 'done');
  assert.equal(lease.holder, 'another host');
});

test('a finished holder releases the lease, also after an error', async () => {
  const lease = new Lease();
  const db = new ServerDatabase('mysql', new RecordingPool((statement) => lease.answer(statement)));
  const { signal } = new AbortController();
  await assert.rejects(
    db.withLease(signal, () => Promise.reject(new Error('失敗'))),
    { message: '失敗' },
  );
  assert.equal(lease.holder, '');
  await db.withLease(signal, async () => assert.notEqual(lease.holder, ''));
  assert.equal(lease.holder, '');
});

test('a failed renewal stops the work and discards its result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lease = new Lease();
  const db = new ServerDatabase('postgres', new RecordingPool((statement) => lease.answer(statement)));
  const started = Promise.withResolvers<void>();
  const running = db.withLease(new AbortController().signal, (signal) => {
    started.resolve();
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve('late')));
  });
  await started.promise;
  lease.renewable = false;
  t.mock.timers.tick(4_000);
  await assert.rejects(running, { code: 'lease' });
});
