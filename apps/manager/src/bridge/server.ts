import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { ServiceSetupError, type Backend, type Rejection, type RejectionCode } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { maxRequest } from '@sacty/contracts/job';
import type { Request, Spec } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import { Stage } from '@sacty/contracts/policy';
import { ExecutionError } from '@sacty/execution/errors';
import { decodeJson } from '@sacty/execution/http/transport';
import { checkRequest, checkSpec } from '@sacty/execution/protocol';

import { KeyedLock } from '../lock.js';
import { drain } from '../request.js';

export interface BridgeOptions {
  /** Pins the image and the place where it runs. A request can choose neither. */
  config: BackendConfig;
  target: Backend;
  /** Every request has to carry it. */
  token: string;
  /** Ends exchanges when the bridge stops. */
  signal: AbortSignal;
}

type Operation = 'ensure' | 'inspect' | 'remove' | 'submit';

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

// Ends before the client gives up, so that it receives the actual cause.
const timeoutMs = 70_000;
const maxSpec = 4096;

const routePattern = /^\/v1\/attempts\/([^/?]+)(\/start)?$/;
// At least 24 characters that a header carries unchanged.
const tokenPattern = /^[\x21-\x7e][\x20-\x7e]{22,}[\x21-\x7e]$/;

const attemptOperations = new Map<string, Operation>([
  ['GET', 'inspect'],
  ['PUT', 'ensure'],
  ['DELETE', 'remove'],
]);
const startOperations = new Map<string, Operation>([['POST', 'submit']]);

/** Serves the attempts of one backend. Nothing about a request or its failure is logged. */
export function createBridgeServer(options: BridgeOptions): Server {
  if (!tokenPattern.test(options.token)) {
    throw new Error('実行先のトークンには24文字以上の英数字か記号が必要です');
  }
  const bridge = new Bridge(options);
  const server = createServer(
    {
      headersTimeout: 5_000,
      requestTimeout: 90_000,
      connectionsCheckingInterval: 5_000,
      keepAliveTimeout: 60_000,
      maxHeaderSize: 32 * 1024,
    },
    (request, response) => void reply(bridge, request, response),
  );
  // Without any traffic. Longer than every operation.
  server.setTimeout(180_000);
  return server;
}

async function reply(bridge: Bridge, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { status, headers = {}, body } = await bridge.answer(request);
  await drain(request);
  if (response.destroyed) return;
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end(body);
}

class Bridge {
  readonly #options: BridgeOptions;
  readonly #authorization: Buffer;
  readonly #lock = new KeyedLock();

  constructor(options: BridgeOptions) {
    this.#options = options;
    this.#authorization = fingerprint(`Bearer ${options.token}`);
  }

  /** Never fails. The reply to an error only names its kind. */
  async answer(request: IncomingMessage): Promise<Reply> {
    if (!timingSafeEqual(fingerprint(header(request, 'authorization')), this.#authorization)) {
      return text(401, 'unauthorized');
    }
    const [, id = '', start = ''] = routePattern.exec(request.url ?? '') ?? [];
    if (id === '') return text(404, 'not found');
    const operations = start === '' ? attemptOperations : startOperations;
    const operation = operations.get(request.method ?? '');
    if (operation === undefined) {
      return text(405, 'method not allowed', { Allow: [...operations.keys()].join(', ') });
    }
    const spec = requestedSpec(request, id, this.#options.config);
    if (spec === undefined) return text(400, 'invalid target');
    try {
      return await this.#run(operation, spec, request);
    } catch (error) {
      return failure(error);
    }
  }

  async #run(operation: Operation, spec: Spec, request: IncomingMessage): Promise<Reply> {
    const { target } = this.#options;
    switch (operation) {
      case 'ensure': {
        const declared = await readJson(request, maxSpec);
        if (declared === undefined || canonicalJson(declared) !== canonicalJson(spec)) {
          return text(400, 'invalid spec');
        }
        return this.#change(spec, request, (signal) => target.ensure(spec, signal));
      }
      case 'inspect':
        return json(200, await target.inspect(spec, this.#deadline()));
      case 'submit': {
        const work = await readJson(request, maxRequest);
        if (!isRequestFor(spec, work)) return text(400, 'invalid request');
        return json(200, await target.submit(spec, work, this.#deadline()));
      }
      case 'remove':
        return this.#change(spec, request, (signal) => target.remove(spec, signal));
    }
  }

  #deadline(): AbortSignal {
    return AbortSignal.any([this.#options.signal, AbortSignal.timeout(timeoutMs)]);
  }

  /**
   * A creation that has started runs to its end, even without a caller. If a
   * removal could overtake it, a container would appear after its removal. A
   * change that had to wait is dropped if its caller has gone by then.
   */
  #change(
    spec: Spec,
    { socket }: IncomingMessage,
    action: (signal: AbortSignal) => Promise<void>,
  ): Promise<Reply> {
    return this.#lock.run(spec.id, async (waited) => {
      if (waited && socket.destroyed) throw new ExecutionError('unavailable');
      await action(AbortSignal.timeout(timeoutMs));
      return { status: 204 };
    });
  }
}

/** Gives values of any length the same size, as a constant-time comparison needs. */
function fingerprint(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Empty if the header is missing or repeated. Two readers could choose different lines. */
function header({ headersDistinct }: IncomingMessage, name: string): string {
  const [value = '', ...others] = headersDistinct[name] ?? [];
  return others.length === 0 ? value : '';
}

function requestedSpec(request: IncomingMessage, id: string, config: BackendConfig): Spec | undefined {
  const name = header(request, 'x-kouba-stage');
  const stage = Object.values(Stage).find((known) => known === name);
  const ttl = header(request, 'x-kouba-ttl');
  if (stage === undefined || !/^[1-9][0-9]{0,3}$/.test(ttl)) return undefined;
  const spec: Spec = { id, image: header(request, 'x-kouba-image'), stage, ttl_seconds: Number(ttl) };
  try {
    checkSpec(config, spec);
    return spec;
  } catch {
    return undefined;
  }
}

function isRequestFor(spec: Spec, value: unknown): value is Request {
  try {
    checkRequest(spec, value as Request);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns undefined unless the body is one unambiguous document within the
 * limit. Fails if the connection closes before the end of the body.
 */
async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  if (header(request, 'content-type') !== 'application/json') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Reads on without storing. Leaving the loop would close the connection
    // before the client can receive the error.
    if (size <= maxBytes) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > maxBytes) return undefined;
  try {
    return decodeJson(Buffer.concat(chunks));
  } catch {
    return undefined;
  }
}

/** Only a cause that the operator can act on is told apart. Its details stay here. */
function failure(error: unknown): Reply {
  if (error instanceof ServiceSetupError) return rejected('not_dispatched');
  switch (error instanceof ExecutionError ? error.code : undefined) {
    case 'conflict':
      return text(409, 'ownership conflict');
    case 'image':
      return rejected('image');
    case 'access':
      return rejected('permission');
    case 'configuration':
      return rejected('configuration');
    default:
      return text(502, 'runtime unavailable');
  }
}

function rejected(code: RejectionCode): Reply {
  const rejection: Rejection = { code };
  return json(422, rejection);
}

function json(status: number, value: unknown): Reply {
  return { status, headers: { 'Content-Type': 'application/json' }, body: canonicalJson(value) };
}

function text(status: number, message: string, headers: Record<string, string> = {}): Reply {
  const type = 'text/plain; charset=utf-8';
  return { status, headers: { 'Content-Type': type, ...headers }, body: `${message}\n` };
}
