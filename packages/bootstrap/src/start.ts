import { ApplicationError, callPort } from '@sacty/application/errors';
import { createService } from '@sacty/application/factory';
import { findOutstanding, type Outstanding } from '@sacty/application/outstanding';
import type { ConsoleService, Service } from '@sacty/application/service';
import { systemSecret } from '@sacty/config/secrets';
import type { Database } from '@sacty/contracts/config';
import type { OpenedStore } from '@sacty/contracts/store';
import { openStore } from '@sacty/storage/index';

import type { StartOptions } from './paths.js';
import { createPorts } from './ports.js';
import { confirmRecipient, publishTo } from './recipient.js';
import { loadSettings } from './settings.js';

export { resolvePaths, type PathOptions, type StartOptions } from './paths.js';

export interface OpenedService {
  service: Service;
  /** What the operator should know about the settings, although it stops nothing. Safe to show. */
  notices?: readonly string[];
  /** Closes the journal. Abort running work and wait for it first. */
  close: () => Promise<void>;
}

/** What the control process needs for the console. */
export interface OpenedConsole extends OpenedService {
  service: ConsoleService;
  automaticWork: boolean;
}

/** What only a person at the command line of this host can use. Never connect it to HTTP. */
export interface OperatorService extends OpenedService {
  /**
   * Returns the same service, but its publications hand the login of this host
   * to a local image. Rejects before anything is published if they could not.
   */
  publishFrom: (image: string, signal?: AbortSignal) => Promise<Service>;
}

/**
 * Reads the settings with the registered projects and opens the journal. The
 * command line and the control process both start here. The message of a failure
 * can be shown to people.
 */
export async function openService(
  options: StartOptions,
  signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OperatorService & OpenedConsole> {
  const { config, automaticWork, notices, problems } = await callPort(() => loadSettings(options, env), signal);
  signal?.throwIfAborted();
  const store = await callPort(() => openJournal(config.database, options.state), signal);
  try {
    signal?.throwIfAborted();
    const ports = createPorts(config, store);
    return {
      service: createService(ports),
      automaticWork,
      notices: [...problems, ...notices],
      publishFrom: async (image, signal) =>
        createService(publishTo(await callPort(() => confirmRecipient(image, signal), signal), ports)),
      close: () => store.close(),
    };
  } catch (error) {
    await store.close().catch(() => undefined);
    throw error;
  }
}

/** What is still open in the journal that these options lead to. */
export interface OutstandingReport extends Outstanding {
  /** Tells a person which journal it was, without the address of a server or a reference to it. */
  place: string;
}

/**
 * Looks through the journal that `openService` would use, but only if it exists.
 * It creates no journal, connects no other part and starts no work.
 */
export async function inspectOutstanding(
  options: StartOptions,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OutstandingReport> {
  const { config } = await callPort(() => loadSettings(options, env), signal);
  signal.throwIfAborted();
  const { database } = config;
  const store = await callPort(() => openJournal(database, options.state, true), signal);
  try {
    const place = store.shared ? `共有 DB（${database?.driver ?? ''}）` : options.state;
    return { place, ...(await findOutstanding(store, signal)) };
  } finally {
    await store.close();
  }
}

async function openJournal(
  database: Database | undefined,
  state: string,
  existing = false,
): Promise<OpenedStore> {
  const { driver, dsn } = database ?? { driver: 'sqlite', dsn: '' };
  if (driver === 'postgres' || driver === 'mysql') {
    return openStore({ driver, dsn: await systemSecret(dsn), existing });
  }
  if (state === '') {
    throw new ApplicationError(
      'invalid',
      'ホームディレクトリを確認できません。-state または SACTY_V2_STATE で保存先を指定してください',
    );
  }
  return openStore({ driver: 'sqlite', directory: state, existing });
}
