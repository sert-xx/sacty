import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { parseAddress } from '@sacty/storage/server/address';
import { MysqlPool } from '@sacty/storage/server/mysql';
import mysql from 'mysql2/promise';
import pg from 'pg';

// 束ねたデータベースドライバが動くかを調べる。接続先があれば問い合わせまで、
// なければ、閉じたポートに拒否されるところまで進むことを確かめる。

async function closedPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address !== null && typeof address === 'object');
  server.close();
  await once(server, 'close');
  return address.port;
}

function sqlite(): Promise<void> {
  const database = new DatabaseSync(':memory:');
  assert.equal(database.prepare('SELECT 1 AS value').get()?.value, 1);
  database.close();
  return Promise.resolve();
}

async function postgres(url: string | undefined): Promise<void> {
  if (url === undefined) {
    const client = new pg.Client({ host: '127.0.0.1', port: await closedPort() });
    await assert.rejects(client.connect(), { code: 'ECONNREFUSED' });
    return;
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    assert.equal((await client.query('SELECT 1')).rowCount, 1);
  } finally {
    await client.end();
  }
}

async function mysqlServer(url: string | undefined): Promise<void> {
  if (url === undefined) {
    const refused = mysql.createConnection({ host: '127.0.0.1', port: await closedPort() });
    await assert.rejects(refused, { code: 'ECONNREFUSED' });
    return;
  }
  // パスワードがキャッシュされるまで、MySQL は暗号化された接続か、未検証の公開鍵を求める。
  // TLS の規則は製品と共有する。既定で証明書の検証を省くのは、このホストへの接続だけ。
  const pool = new MysqlPool(parseAddress('mysql', url));
  try {
    const connection = await pool.connect();
    const { rows } = await connection.execute({ sql: 'SELECT 1', values: [] });
    connection.release(false);
    assert.equal(rows.length, 1);
  } finally {
    await pool.close();
  }
}

async function probe(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`${name}: 動作しました`);
  } catch (error) {
    // 例外の本文には接続先が含まれることがあるので、種類だけを出す。
    const kind = error instanceof Error && 'code' in error ? String(error.code) : 'コードのない例外';
    console.error(`${name}: 失敗しました (${kind})`);
    process.exitCode = 1;
  }
}

const postgresURL = process.env.SACTY_TEST_POSTGRES_URL;
const mysqlURL = process.env.SACTY_TEST_MYSQL_URL;
await probe('SQLite', sqlite);
await probe(`PostgreSQL (${postgresURL ? '接続' : '読み込み'})`, () => postgres(postgresURL || undefined));
await probe(`MySQL (${mysqlURL ? '接続' : '読み込み'})`, () => mysqlServer(mysqlURL || undefined));
