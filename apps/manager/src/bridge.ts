import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Backend as BackendConfig, Config } from '@sacty/contracts/config';
import { loadConfig } from '@sacty/config/load';
import { systemSecret } from '@sacty/config/secrets';
import { openBackend } from '@sacty/execution/backend';

import { bridgeUsage, parseBridgeArguments } from './bridge/arguments.js';
import type { BridgeArguments } from './bridge/arguments.js';
import { createBridgeServer } from './bridge/server.js';
import { close } from './listener.js';

type Info = (line: string) => void;

export async function startBridge(args: readonly string[], signal: AbortSignal, info: Info): Promise<void> {
  const options = parseBridgeArguments(args);
  if (options.help) info(bridgeUsage);
  else await runBridge(await loadConfig(options.config), options, signal, info);
}

/**
 * Offers one backend of this host to a controller elsewhere, with a separate
 * environment for each attempt. Serves until the signal is aborted.
 */
export async function runBridge(
  config: Config,
  options: BridgeArguments,
  signal: AbortSignal,
  info: Info,
): Promise<void> {
  const target = selectTarget(config, options.backend);
  const server = createBridgeServer({
    config: target,
    target: openBackend(target, systemSecret, config.services),
    token: await systemSecret(options.tokenRef),
    signal,
  });
  try {
    info(`Sacty bridge ${await listen(server, options.address)}`);
    if (!signal.aborted) await once(signal, 'abort');
  } finally {
    await close(server);
  }
}

function selectTarget(config: Config, name: string): BackendConfig {
  const target = new Map(Object.entries(config.backends ?? {})).get(name);
  if (
    target === undefined ||
    target.workspace === 'task' ||
    (target.kind !== 'docker' && target.kind !== 'kubernetes')
  ) {
    throw new Error('bridge には workspace: task のない docker または kubernetes の実行先を指定してください');
  }
  return target;
}

/** Returns the actual address, because port 0 selects a free port. */
async function listen(server: Server, { host, port }: BridgeArguments['address']): Promise<string> {
  try {
    server.listen({ host, port });
    await once(server, 'listening');
  } catch {
    throw new Error('bridge の待ち受け先を使えません。同じポートを使うプロセスがないか確認してください');
  }
  const { port: actual } = server.address() as AddressInfo;
  return `${host.includes(':') ? `[${host}]` : host}:${actual}`;
}
