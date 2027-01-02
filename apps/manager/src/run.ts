import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Backend, WorkspaceBackend } from '@sacty/contracts/backend';
import type { Backend as BackendConfig, Config } from '@sacty/contracts/config';
import { systemSecret } from '@sacty/config/secrets';
import { openBackend, openPublisher } from '@sacty/execution/backend';
import { managerAddress } from '@sacty/execution/http/address';
import { KubernetesBackend } from '@sacty/execution/kubernetes';

import { openOperations } from './operations.js';
import { managerAccess } from './access.js';
import type { ManagerArguments } from './arguments.js';
import { openDefinitions } from './definitions.js';
import { close, listen, listenForProbes } from './listener.js';
import { createManagerServer, createProbeServer } from './server.js';
import { ManagerService } from './service.js';

export interface Output {
  info: (line: string) => void;
  warn: (line: string) => void;
}

const reapIntervalMs = 3 * 60_000;
const reapTimeoutMs = 25_000;

/** Serves until the signal is aborted. */
export async function runManager(
  config: Config,
  options: ManagerArguments,
  signal: AbortSignal,
  output: Output,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { target, endpoint } = selectBackends(config, options);
  const address = managerAddress(endpoint);
  if (target.kind !== 'kubernetes') {
    if (options.healthPort !== undefined) throw new Error('起動確認のポートは Kubernetes 用です');
    if (address.kind !== 'socket') {
      throw new Error('ローカル Docker の Manager には専用の socket を指定してください');
    }
  }
  const backend = openWorkspace(target, config.services);
  const access = managerAccess(config, options.as);
  // The registrations have no other use here, so nothing else opens them.
  const definable = options.publish && access.definable !== undefined;
  const service = new ManagerService({
    image: target.image,
    target: backend,
    open: (image) => openWorkspace({ ...target, image }, config.services),
    access,
    operate: await openOperations(config, options.as, target, env),
    publisher: options.publish ? openPublisher(target, systemSecret) : undefined,
    defines: definable ? await openDefinitions(config, env, output.warn) : undefined,
    signal,
  });
  const server = createManagerServer(service, address.host);
  const probe = createProbeServer();
  try {
    await listen(server, address);
    if (options.healthPort !== undefined) await listenForProbes(probe, options.healthPort);
    output.info(`Sacty Manager ${address.kind === 'socket' ? address.path : address.host}`);
    if (options.publish && backend instanceof KubernetesBackend) {
      await reapPublishers(backend, signal, output);
    } else if (!signal.aborted) {
      await once(signal, 'abort');
    }
  } finally {
    await Promise.all([close(server), close(probe)]);
  }
}

function selectBackends(
  config: Config,
  options: ManagerArguments,
): { target: BackendConfig; endpoint: BackendConfig } {
  const backends = new Map(Object.entries(config.backends ?? {}));
  const target = backends.get(options.backend);
  const endpoint = backends.get(options.as);
  if (
    target === undefined ||
    endpoint?.kind !== 'manager' ||
    target.image !== endpoint.image ||
    target.workspace !== 'task' ||
    (target.kind !== 'docker' && target.kind !== 'kubernetes')
  ) {
    throw new Error('manager には同じイメージを使う管理先と接続先を指定してください');
  }
  return { target, endpoint };
}

function openWorkspace(config: BackendConfig, sites?: Config['services']): WorkspaceBackend {
  const backend = openBackend(config, systemSecret, sites);
  if (!hostsWorkspace(backend)) throw new Error('管理先には workspace: task を指定してください');
  return backend;
}

function hostsWorkspace(backend: Backend): backend is WorkspaceBackend {
  return backend.load !== undefined;
}

/** Collects the publishers of an interrupted manager, until the signal is aborted. */
async function reapPublishers(backend: KubernetesBackend, signal: AbortSignal, output: Output): Promise<void> {
  while (!signal.aborted) {
    try {
      await backend.reapPublishers(AbortSignal.any([signal, AbortSignal.timeout(reapTimeoutMs)]));
    } catch {
      if (!signal.aborted) {
        output.warn('公開用 Pod の回収を確認できません。専用の名前空間と権限を確認してください。');
      }
    }
    await sleep(reapIntervalMs, undefined, { signal }).catch(() => undefined);
  }
}
