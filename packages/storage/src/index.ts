import type { OpenedStore, StoreOptions } from '@sacty/contracts/store';

import { LocalDatabase } from './local/database.js';
import { openServer } from './server/open.js';
import { SqlStore } from './store.js';

/**
 * Opens the journal at the given place, and creates it if the place is still
 * empty. Rejects with `storage`, without a change, if it holds other data.
 */
export async function openStore(options: StoreOptions): Promise<OpenedStore> {
  if (options.driver === 'sqlite') return new SqlStore(new LocalDatabase(options.directory));
  return new SqlStore(await openServer(options.driver, options.dsn));
}
