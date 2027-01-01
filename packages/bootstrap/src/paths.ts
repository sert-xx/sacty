import { join, resolve } from 'node:path';

import { ApplicationError, checkInput } from '@sacty/application/errors';
import { validateDatabase } from '@sacty/config/load';
import type { Database } from '@sacty/contracts/config';

/** What a person selects at the start. An omitted or empty value counts as not selected. */
export interface PathOptions {
  config?: string;
  state?: string;
  driver?: string;
  /** A reference to the connection string, never the string itself. */
  dsn?: string;
}

export interface StartOptions {
  config: string;
  /** Nobody has selected this file. Without it, the standard settings apply. */
  optionalConfig?: true;
  /** Empty without a home directory. Then only a database on a server can be used. */
  state: string;
  /** Replaces the database of the settings file as a whole. */
  database?: Database;
}

/**
 * Applies the environment and the defaults. The place of the journal does not
 * depend on the settings file, so moving that file never starts a second one.
 * Pass the whole result to `openService`.
 */
export function resolvePaths(options: PathOptions = {}, env: NodeJS.ProcessEnv = process.env): StartOptions {
  if (env.SACTY_V2_SETTINGS === 'database') {
    throw new ApplicationError(
      'invalid',
      'DB だけで設定を管理する方式（SACTY_V2_SETTINGS=database）は廃止しました。設定は YAML ファイルにして Git で管理し、-config で指定してください',
    );
  }
  const home = env.HOME ? join(env.HOME, '.sacty-v2') : '';
  const state = options.state || env.SACTY_V2_STATE || home;
  const paths: StartOptions = {
    config: resolve(options.config || 'sacty-v2.yaml'),
    state: state === '' ? '' : resolve(state),
  };
  // A selected file that is missing is a mistake, never a reason to use other settings.
  if (!options.config) paths.optionalConfig = true;
  const driver = options.driver || env.SACTY_V2_DB_DRIVER || '';
  const dsn = options.dsn || env.SACTY_V2_DSN_REF || '';
  if (driver !== '' || dsn !== '') paths.database = checkInput(() => selectDatabase(driver, dsn));
  return paths;
}

function selectDatabase(driver: string, dsn: string): Database {
  const database = { driver, dsn };
  validateDatabase(database);
  return database;
}
