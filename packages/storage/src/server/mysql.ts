import mysql, {
  type Pool as DriverPool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';

import { asParameter, DuplicateError, integer, type Result, type Statement } from '../sql.js';
import type { Address } from './address.js';
import type { Connection, Pool } from './database.js';
import { PacketGuard } from './packet.js';

const duplicateEntry = 1062;

export class MysqlPool implements Pool {
  readonly #pool: DriverPool;
  /** By physical connection. After a reconnect, the limit can be lower than before. */
  readonly #guards = new WeakMap<object, PacketGuard>();

  constructor({ host, port, user, password, database, tls }: Address) {
    this.#pool = mysql.createPool({
      ...(host.startsWith('/') ? { socketPath: host } : { host, port }),
      user,
      password,
      database,
      ...(tls !== undefined && {
        ssl: { rejectUnauthorized: tls.verify !== 'none', verifyIdentity: tls.verify === 'full' },
      }),
      // In MySQL, the name of a collation also selects its character set.
      charset: 'utf8mb4_bin',
      // The server must not be able to request files from this host.
      flags: ['-LOCAL_FILES'],
      connectionLimit: 8,
      maxIdle: 3,
      idleTimeout: 180_000,
      connectTimeout: 10_000,
      enableKeepAlive: true,
    });
    // Without a listener, a repeated error of a lost connection would end the process.
    this.#pool.on('connection', (connection) => {
      connection.on('error', () => undefined);
    });
  }

  async connect(): Promise<Connection> {
    const connection = await this.#pool.getConnection();
    const guard = this.#guardOf(connection);
    return {
      execute: async (statement) => {
        await guard.check(statement.values, () => packetLimit(connection));
        return execute(connection, statement);
      },
      release: (broken) => {
        if (broken) connection.destroy();
        else connection.release();
      },
    };
  }

  close(): Promise<void> {
    return this.#pool.end();
  }

  /** The pool returns a new wrapper for each use, but the connection in it stays the same. */
  #guardOf({ connection }: PoolConnection): PacketGuard {
    let guard = this.#guards.get(connection);
    if (guard === undefined) {
      guard = new PacketGuard();
      this.#guards.set(connection, guard);
    }
    return guard;
  }
}

/** The server applies the larger of the two, as they were when the connection was opened. */
async function packetLimit(connection: PoolConnection): Promise<number> {
  const [rows] = await connection.query<RowDataPacket[]>(
    'SELECT GREATEST(@@max_allowed_packet,@@net_buffer_length) AS size',
  );
  return integer(rows[0], 'size');
}

async function execute(connection: PoolConnection, { sql, values }: Statement): Promise<Result> {
  type Response = RowDataPacket[] | ResultSetHeader;
  try {
    // Prepared statements send objects as they are. Escaping them would double their size.
    const [result] =
      values.length === 0
        ? await connection.query<Response>(sql)
        : await connection.execute<Response>(sql, values.map(asParameter));
    if (Array.isArray(result)) return { rows: result, changes: 0 };
    return { rows: [], changes: result.affectedRows };
  } catch (error) {
    if (error instanceof Error && 'errno' in error && error.errno === duplicateEntry)
      throw new DuplicateError();
    throw error;
  }
}
