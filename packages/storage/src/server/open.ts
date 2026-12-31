import { StoreError } from '@sacty/contracts/store';

import { parseAddress, type Address, type ServerDriver } from './address.js';
import { initialize, requireJournal } from './admission.js';
import { ServerDatabase } from './database.js';
import { MysqlPool } from './mysql.js';
import { PostgresPool } from './postgres.js';

export async function openServer(driver: ServerDriver, dsn: string, existing = false): Promise<ServerDatabase> {
  const pool = createPool(driver, parseAddress(driver, dsn));
  const db = new ServerDatabase(driver, pool);
  try {
    const schema = await db.read(existing ? requireJournal(driver) : initialize(driver));
    if (pool instanceof PostgresPool) pool.pinSchema(schema);
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

/** Does not connect yet. */
function createPool(driver: ServerDriver, address: Address): PostgresPool | MysqlPool {
  try {
    return driver === 'postgres' ? new PostgresPool(address) : new MysqlPool(address);
  } catch {
    // For example, the certificate file cannot be read.
    throw new StoreError('address');
  }
}
