import { NotDispatched } from '@sacty/contracts/operations';
import type { ManagerOperation, ManagerReply, Publication } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';

import { ExecutionError } from '../errors.js';
import { checkSpec } from '../protocol.js';
import { managerAddress } from './address.js';
import type { ManagerAddress } from './address.js';
import { createCall, decodeReply, encodeCall, protocolHeader, protocolVersion } from './messages.js';
import type { ManagerCall } from './messages.js';
import { isSocket, privateSocketDirectory } from './socket.js';
import { sendRequest } from './transport.js';

// Longer than any operation of a manager, so that its own error arrives first.
const timeoutMs = 155_000;

/** Speaks the manager API to a peer on the same host or in the same pod. */
export class ManagerClient {
  readonly #config: BackendConfig;
  readonly #address: ManagerAddress;

  constructor(config: BackendConfig) {
    this.#config = config;
    this.#address = managerAddress(config);
  }

  async ensure(spec: Spec, signal?: AbortSignal): Promise<void> {
    await this.#run('ensure', { spec }, signal);
  }

  async inspect(spec: Spec, signal?: AbortSignal): Promise<Status> {
    return present((await this.#run('inspect', { spec }, signal)).status);
  }

  async load(spec: Spec, source: Source, signal?: AbortSignal): Promise<Manifest> {
    return present((await this.#run('load', { spec, source }, signal)).manifest);
  }

  async submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status> {
    return present((await this.#run('submit', { spec, request }, signal)).status);
  }

  async remove(spec: Spec, signal?: AbortSignal): Promise<void> {
    await this.#run('remove', { spec }, signal);
  }

  async operate(invocation: import('@sacty/contracts/operations').Invocation, signal?: AbortSignal) {
    return present((await this.#run('operate', { invocation }, signal)).proof);
  }

  async publish(publication: Publication, signal?: AbortSignal): Promise<string> {
    return present((await this.#run('publish', { publication }, signal)).head);
  }

  async #run(operation: ManagerOperation, body: object, signal?: AbortSignal): Promise<ManagerReply> {
    const call = createCall(operation, body);
    if (call.operation !== 'publish' && call.operation !== 'operate') checkSpec(this.#config, call.body.spec);
    return this.#send(call, signal);
  }

  async #send(call: ManagerCall, signal?: AbortSignal): Promise<ManagerReply> {
    const body = encodeCall(call);
    const address = this.#address;
    if (address.kind === 'socket') {
      const privateDirectory = await privateSocketDirectory(address.path);
      if (!privateDirectory || !(await isSocket(address.path))) {
        if (call.operation === 'operate') throw new NotDispatched();
        throw new ExecutionError(privateDirectory ? 'unavailable' : 'access');
      }
    }
    const reply = await sendRequest({
      method: 'POST',
      url: `http://${address.host}/v2/${call.operation}`,
      headers: {
        host: address.host,
        'content-type': 'application/json',
        [protocolHeader]: protocolVersion,
      },
      body,
      ...(address.kind === 'socket' ? { socket: address.path } : {}),
      timeoutMs,
      signal,
    });
    const [contentType, ...repeated] = reply.contentTypes;
    if (contentType !== 'application/json' || repeated.length > 0) throw new ExecutionError('invalid');
    return decodeReply(call, reply.status, reply.body);
  }
}

/** The reply was already matched with its operation. */
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new ExecutionError('invalid');
  return value;
}
