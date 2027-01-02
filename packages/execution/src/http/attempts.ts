import { validateHeaderValue } from 'node:http';

import {
  ServiceSetupError,
  type Backend,
  type ManagerErrorCode,
  type RejectionCode,
} from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Request, Spec, Status } from '@sacty/contracts/job';
import { checkUrl, SecretError } from '@sacty/config/secrets';
import type { Secrets } from '@sacty/config/secrets';

import { ExecutionError } from '../errors.js';
import { checkRequest, checkSpec, encodeMessage, isObject, parseStatus } from '../protocol.js';
import { decodeJson, sendRequest } from './transport.js';
import type { HttpCall, HttpReply } from './transport.js';

const timeoutMs = 75_000;
const maxRejection = 1024;

/**
 * A person has to correct the credential. Without the code, a caller would take
 * this for a lost connection and try again.
 */
class CredentialError extends SecretError {
  readonly code: ManagerErrorCode = 'access';
}

/** Speaks the API of a separate execution service, with one environment for each attempt. */
export class AttemptClient implements Backend {
  readonly #config: BackendConfig;
  readonly #secrets: Secrets;
  readonly #base: string;
  readonly #secret: string;

  constructor(config: BackendConfig, secrets: Secrets) {
    const { base_url: base = '', secret = '' } = config;
    if (config.kind !== 'http' || config.workspace !== undefined || !checkUrl(base) || secret === '') {
      throw new ExecutionError('configuration');
    }
    this.#config = config;
    this.#secrets = secrets;
    this.#base = base.replace(/\/+$/, '');
    this.#secret = secret;
  }

  async ensure(spec: Spec, signal?: AbortSignal): Promise<void> {
    requireStatus(await this.#send(spec, { method: 'PUT', body: encodeMessage(spec), signal }), 204);
  }

  async inspect(spec: Spec, signal?: AbortSignal): Promise<Status> {
    const reply = requireStatus(await this.#send(spec, { method: 'GET', signal }), 200);
    return parseStatus(reply.body, spec.id);
  }

  async submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status> {
    checkRequest(spec, request);
    const body = encodeMessage(request);
    const reply = requireStatus(
      await this.#send(spec, { method: 'POST', body, signal }, '/start'),
      200,
      !!request.input.services,
    );
    return parseStatus(reply.body, spec.id);
  }

  async remove(spec: Spec, signal?: AbortSignal): Promise<void> {
    requireStatus(await this.#send(spec, { method: 'DELETE', signal }), 204);
  }

  async #send(spec: Spec, call: Pick<HttpCall, 'method' | 'body' | 'signal'>, suffix = ''): Promise<HttpReply> {
    checkSpec(this.#config, spec);
    const authorization = await this.#authorization();
    return sendRequest({
      ...call,
      url: `${this.#base}/v1/attempts/${spec.id}${suffix}`,
      headers: {
        authorization,
        'x-kouba-stage': spec.stage,
        'x-kouba-image': spec.image,
        'x-kouba-ttl': String(spec.ttl_seconds),
        ...(call.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      timeoutMs,
    });
  }

  async #authorization(): Promise<string> {
    try {
      const value = `Bearer ${await this.#secrets(this.#secret)}`;
      // Sending an invalid value would fail like a lost connection.
      validateHeaderValue('authorization', value);
      return value;
    } catch {
      // The cause can contain the reference or the value.
      throw new CredentialError();
    }
  }
}

function requireStatus(reply: HttpReply, expected: number, serviceSubmission = false): HttpReply {
  const { status } = reply;
  if (status === expected) return reply;
  if (status === 401 || status === 403) throw new CredentialError();
  if (status === 409) throw new ExecutionError('conflict');
  if (status === 422) throw rejection(reply.body, serviceSubmission);
  throw new ExecutionError(status === 429 || status >= 500 ? 'unavailable' : 'invalid');
}

const causes: Readonly<Record<Exclude<RejectionCode, 'not_dispatched'>, 'access' | 'configuration' | 'image'>> =
  {
    image: 'image',
    permission: 'access',
    configuration: 'configuration',
  };

/** Only a known cause is shown to people. Any other text could be a remote log. */
function rejection(data: Buffer, serviceSubmission: boolean): ExecutionError | ServiceSetupError {
  try {
    const reply = data.length <= maxRejection ? decodeJson(data) : undefined;
    if (isObject(reply) && Object.keys(reply).length === 1) {
      if (serviceSubmission && reply['code'] === 'not_dispatched') return new ServiceSetupError();
      const cause = Object.entries(causes).find(([code]) => code === reply['code']);
      if (cause !== undefined) return new ExecutionError(cause[1]);
    }
  } catch {
    // Reported below like every other unexpected reply.
  }
  return new ExecutionError('invalid');
}
