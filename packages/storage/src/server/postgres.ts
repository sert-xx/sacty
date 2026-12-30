import { readFileSync } from 'node:fs';
import type { ConnectionOptions } from 'node:tls';

import pg, { type ClientConfig, type Pool as DriverPool, type PoolClient } from 'pg';

import { asParameter, DuplicateError, type Result, type Row, type Statement } from '../sql.js';
import type { Address } from './address.js';
import type { Connection, Pool } from './database.js';

const uniqueViolation = '23505';

/**
 * Connects as if PGOPTIONS were not set. It could select another schema, and a
 * later start without it would not find the journal there. The driver looks it
 * up for each connection unless `options` has a value. A blank value is not an
 * alternative, because it would be sent and a connection pooler may refuse it.
 */
class Client extends pg.Client {
  constructor(config?: ClientConfig) {
    const { PGOPTIONS } = process.env;
    delete process.env.PGOPTIONS;
    try {
      super(config);
    } finally {
      if (PGOPTIONS !== undefined) process.env.PGOPTIONS = PGOPTIONS;
    }
  }
}

export class PostgresPool implements Pool {
  readonly #pool: DriverPool;
  readonly #pinned = new WeakSet<PoolClient>();
  #searchPath: string | undefined;

  constructor(address: Address) {
    this.#pool = new pg.Pool({
      Client,
      host: address.host,
      port: address.port,
      user: address.user,
      database: address.database,
      // Given as a string, an empty password would be looked up in the environment and the home directory.
      password: () => address.password,
      // Undefined would be looked up in the environment.
      ssl: tlsOptions(address) ?? false,
      max: 8,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 180_000,
      maxLifetimeSeconds: 1_800,
      keepAlive: true,
    });
    // Without listeners, a lost connection would end the process. The pool
    // replaces an idle one, and a script in progress fails by itself.
    this.#pool.on('error', () => undefined);
    this.#pool.on('connect', (client) => client.on('error', () => undefined));
  }

  /**
   * Keeps every connection on the inspected schema. Otherwise a schema added
   * later, such as one named after the user, could redirect new connections.
   */
  pinSchema(schema: string): void {
    this.#searchPath = `"${schema.replaceAll('"', '""')}"`;
  }

  async connect(): Promise<Connection> {
    const client = await this.#pool.connect();
    if (this.#searchPath !== undefined && !this.#pinned.has(client)) {
      try {
        await client.query("SELECT set_config('search_path',$1,false)", [this.#searchPath]);
      } catch (error) {
        client.release(true);
        throw error;
      }
      this.#pinned.add(client);
    }
    return {
      execute: (statement) => execute(client, statement),
      release: (broken) => client.release(broken),
    };
  }

  close(): Promise<void> {
    return this.#pool.end();
  }
}

async function execute(client: PoolClient, { sql, values }: Statement): Promise<Result> {
  try {
    const { rows, rowCount } = await client.query<Row>(numbered(sql), values.map(asParameter));
    return { rows, changes: rowCount ?? 0 };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === uniqueViolation) throw new DuplicateError();
    throw error;
  }
}

function numbered(sql: string): string {
  let count = 0;
  return sql.replaceAll('?', () => `$${++count}`);
}

function tlsOptions({ host, tls }: Address): ConnectionOptions | undefined {
  if (tls === undefined) return undefined;
  return {
    // Without it, the certificate would be compared with localhost if the host is an IP address.
    host,
    rejectUnauthorized: tls.verify !== 'none',
    ...(tls.root !== undefined && { ca: readFileSync(tls.root) }),
    ...(tls.verify === 'ca' && { checkServerIdentity: () => undefined }),
  };
}
