import { ApplicationError, callPort } from '@sacty/application/errors';
import { createService } from '@sacty/application/factory';
import type { Service } from '@sacty/application/service';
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
): Promise<OperatorService> {
  const { config, notices, problems } = await callPort(() => loadSettings(options, env), signal);
  signal?.throwIfAborted();
  const store = await callPort(() => openJournal(config.database, options.state), signal);
  try {
    signal?.throwIfAborted();
    const ports = createPorts(config, store);
    return {
      service: createService(ports),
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

async function openJournal(database: Database | undefined, state: string): Promise<OpenedStore> {
  const { driver, dsn } = database ?? { driver: 'sqlite', dsn: '' };
  if (driver === 'postgres' || driver === 'mysql') return openStore({ driver, dsn: await systemSecret(dsn) });
  if (state === '') {
    throw new ApplicationError(
      'invalid',
      'ホームディレクトリを確認できません。-state または SACTY_V2_STATE で保存先を指定してください',
    );
  }
  return openStore({ driver: 'sqlite', directory: state });
}
