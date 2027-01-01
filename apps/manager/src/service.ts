import { NotDispatched } from '@sacty/contracts/operations';
import { PublicationError } from '@sacty/contracts/backend';
import type { ManagerReply, Publication, Publisher, WorkspaceBackend } from '@sacty/contracts/backend';
import type { Status } from '@sacty/contracts/job';
import { ExecutionError } from '@sacty/execution/errors';
import { checkReply } from '@sacty/execution/http/messages';
import type { ManagerCall, RuntimeSpec } from '@sacty/execution/http/messages';
import type { TargetCheck } from '@sacty/integrations/projects/publication';

import { canPublish, canRead } from './access.js';
import type { ManagerAccess } from './access.js';
import { KeyedLock } from './lock.js';

export interface ManagerOptions {
  operate?:
    | ((
        call: import('@sacty/contracts/operations').Invocation,
        signal: AbortSignal,
        connected: () => boolean,
      ) => Promise<Record<string, string>>)
    | undefined;
  /** The image of the target. Any other image has to be registered. */
  image: string;
  target: WorkspaceBackend;
  /** Opens the same target for another image. */
  open: (image: string) => WorkspaceBackend;
  access: ManagerAccess;
  /** Absent unless the operator allows this manager to publish. */
  publisher?: Publisher | undefined;
  /** Asks the definitions of the registered projects. Absent if only the settings permit to publish. */
  defines?: TargetCheck | undefined;
  /** Ends exchanges when the manager stops. */
  signal: AbortSignal;
}

// Both end before the client gives up, so that it receives the actual cause.
const lifecycleTimeoutMs = 70_000;
const exchangeTimeoutMs = 135_000;
/** Part of the exchange. It leaves a publisher the two minutes that it may take. */
const definitionTimeoutMs = 15_000;

/** Starts, observes and removes environments. It never judges a stage or a result. */
export class ManagerService {
  readonly #options: ManagerOptions;
  readonly #lock = new KeyedLock();

  constructor(options: ManagerOptions) {
    this.#options = options;
  }

  /**
   * A change that had to wait only starts if the caller is certainly still
   * connected. The caller may have given up on it and decided differently.
   */
  async execute(call: ManagerCall, connected: () => boolean): Promise<ManagerReply> {
    return checkReply(call, await this.#run(call, connected));
  }

  async #run(call: ManagerCall, connected: () => boolean): Promise<ManagerReply> {
    if (call.operation === 'operate') {
      if (!this.#options.operate || !connected()) throw new NotDispatched();
      return { proof: await this.#options.operate(call.body.invocation, this.#deadline(), connected) };
    }
    if (call.operation === 'publish') return this.#publish(call.body.publication, connected);
    const { spec } = call.body;
    const registered = this.#registered(spec.image);
    switch (call.operation) {
      case 'remove':
        // Also allowed for a retired image. The target checks the ownership.
        return this.#change(spec, connected, (target, signal) => target.remove(spec, signal));
      case 'inspect':
        return { status: registered ? await this.#inspect(spec) : await this.#inspectRetired(spec) };
      case 'ensure':
        if (!registered) break;
        return this.#change(spec, connected, (target, signal) => target.ensure(spec, signal));
      case 'load': {
        const { source } = call.body;
        const readable =
          spec.remote !== true ||
          (canRead(this.#options.access, source.github, source.paths) &&
            (source.together?.others ?? []).every((item) =>
              canRead(this.#options.access, item.github, item.paths),
            ));
        if (!registered || !readable) break;
        return { manifest: await this.#target(spec).load(spec, source, this.#deadline()) };
      }
      case 'submit':
        if (!registered) break;
        return { status: await this.#target(spec).submit(spec, call.body.request, this.#deadline()) };
    }
    throw new ExecutionError('access');
  }

  #registered(image: string): boolean {
    return image === this.#options.image || this.#options.access.images.includes(image);
  }

  #target({ image }: RuntimeSpec): WorkspaceBackend {
    return image === this.#options.image ? this.#options.target : this.#options.open(image);
  }

  #deadline(): AbortSignal {
    return AbortSignal.any([this.#options.signal, AbortSignal.timeout(exchangeTimeoutMs)]);
  }

  /**
   * A creation that has started runs to its end, even without a caller. If a
   * removal could overtake it, an environment would appear after its removal.
   */
  #change(
    spec: RuntimeSpec,
    connected: () => boolean,
    action: (target: WorkspaceBackend, signal: AbortSignal) => Promise<void>,
  ): Promise<ManagerReply> {
    return this.#lock.run(spec.runtime, async (waited) => {
      if (waited && !connected()) throw new ExecutionError('unavailable');
      await action(this.#target(spec), AbortSignal.timeout(lifecycleTimeoutMs));
      return {};
    });
  }

  async #inspect(spec: RuntimeSpec): Promise<Status> {
    return this.#target(spec).inspect(spec, this.#deadline());
  }

  /** Confirms a removal, without the identity or the result of the environment. */
  async #inspectRetired(spec: RuntimeSpec): Promise<Status> {
    const status = await this.#inspect(spec).catch(() => undefined);
    if (status?.phase !== 'missing' && status?.phase !== 'lost') throw new ExecutionError('access');
    return { id: spec.id, phase: status.phase };
  }

  #publish(publication: Publication, connected: () => boolean): Promise<ManagerReply> {
    const { access, defines, publisher } = this.#options;
    const { branch, github } = publication;
    const permitted = canPublish(access, github, branch);
    const definable = defines !== undefined && access.definable?.(github) === true;
    if (publisher === undefined || !(permitted || definable)) {
      // Nothing has started. A general refusal of access would leave the outcome open.
      throw new PublicationError('unwritten');
    }
    return this.#lock.run(publication.id, async (waited) => {
      if (waited && !connected()) throw new ExecutionError('unavailable');
      const signal = this.#deadline();
      if (!permitted) await this.#requireDefined(publication, connected, signal);
      return { head: await publisher(publication, signal) };
    });
  }

  /**
   * Whatever goes wrong here, this call has written nothing and says so. That also
   * holds for a caller that has left meanwhile and may have decided differently.
   */
  async #requireDefined(
    { branch, github }: Publication,
    connected: () => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(definitionTimeoutMs)]);
    const defined = await this.#options.defines?.({ github, branch }, limit).catch(() => false);
    if (defined !== true || !connected()) throw new PublicationError('unwritten');
  }
}
