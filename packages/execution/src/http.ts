import type { Publication, WorkspaceBackend } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';
import type { Secrets } from '@sacty/config/secrets';

import { ExecutionError } from './errors.js';
import { AttemptClient } from './http/attempts.js';
import { ManagerClient } from './http/manager.js';

/**
 * Reaches an execution over HTTP, either through a manager next to this process
 * or through a separate service. Only a manager can load a source or publish.
 */
export class HttpBackend implements WorkspaceBackend {
  readonly #client: ManagerClient | AttemptClient;

  constructor(config: BackendConfig, secrets: Secrets) {
    this.#client = config.kind === 'manager' ? new ManagerClient(config) : new AttemptClient(config, secrets);
  }

  ensure(spec: Spec, signal?: AbortSignal): Promise<void> {
    return this.#client.ensure(spec, signal);
  }

  inspect(spec: Spec, signal?: AbortSignal): Promise<Status> {
    return this.#client.inspect(spec, signal);
  }

  async load(spec: Spec, source: Source, signal?: AbortSignal): Promise<Manifest> {
    return this.#manager().load(spec, source, signal);
  }

  submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status> {
    return this.#client.submit(spec, request, signal);
  }

  remove(spec: Spec, signal?: AbortSignal): Promise<void> {
    return this.#client.remove(spec, signal);
  }

  async publish(publication: Publication, signal?: AbortSignal): Promise<string> {
    return this.#manager().publish(publication, signal);
  }

  #manager(): ManagerClient {
    if (this.#client instanceof ManagerClient) return this.#client;
    throw new ExecutionError('configuration');
  }
}
