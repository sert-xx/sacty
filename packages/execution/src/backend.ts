import { validateBackend } from '@sacty/config/load/backend';
import type { Secrets } from '@sacty/config/secrets';
import type { Backend, Publisher } from '@sacty/contracts/backend';
import type { Backend as BackendConfig, Config } from '@sacty/contracts/config';

import { dockerPublisher } from './docker-publisher.js';
import { DockerBackend } from './docker.js';
import { ExecutionError } from './errors.js';
import { HttpBackend } from './http.js';
import { KubernetesBackend } from './kubernetes.js';

/** The settings are checked again, because their values become arguments of a CLI. */
export function openBackend(config: BackendConfig, secrets: Secrets, sites?: Config['services']): Backend {
  validateBackend(config);
  const connections = sites ? { sites, secrets } : undefined;
  switch (config.kind) {
    case 'docker':
      return new DockerBackend(config, undefined, connections);
    case 'kubernetes':
      return new KubernetesBackend(config, undefined, connections);
    case 'manager':
    case 'http':
      return new HttpBackend(config, secrets);
  }
}

/**
 * Publishes where the workspace of the task runs. There is no fallback, because
 * the login of the operator must not reach a target that was not configured.
 */
export function openPublisher(config: BackendConfig, secrets: Secrets): Publisher {
  validateBackend(config);
  if (config.workspace !== 'task') {
    throw new ExecutionError('configuration', 'この実行先では GitHub への公開を利用できません');
  }
  if (config.kind === 'docker') return dockerPublisher(config.image);
  const backend =
    config.kind === 'kubernetes' ? new KubernetesBackend(config) : new HttpBackend(config, secrets);
  return (publication, signal) => backend.publish(publication, signal);
}
