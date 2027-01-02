import { NotDispatched } from '@sacty/contracts/operations';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { maxManagerRequest, PublicationError, ServiceSetupError } from '@sacty/contracts/backend';
import { maxResponse } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import { ExecutionError } from '@sacty/execution/errors';
import {
  decodeCall,
  errorStatus,
  protocolHeader,
  protocolVersion,
  rejectionStatus,
} from '@sacty/execution/http/messages';

import { drain } from './request.js';
import type { ManagerService } from './service.js';

const prefix = '/v2/';

/** Serves the manager API. Nothing about a request or its failure is logged. */
export function createManagerServer(service: ManagerService, host: string): Server {
  const server = createServer(
    {
      headersTimeout: 5_000,
      requestTimeout: 90_000,
      connectionsCheckingInterval: 5_000,
      maxHeaderSize: 32 * 1024,
      // A missing host is refused below, with the error format of the API.
      requireHostHeader: false,
    },
    (request, response) => void reply(service, host, request, response),
  );
  // A client may close its sending side after the request. By default, Node.js
  // would then close the connection before the reply is ready. The property is
  // not documented, but no option of createServer replaces it. If it stopped
  // working, such a client would lose its reply, and a test would fail.
  Object.assign(server, { httpAllowHalfOpen: true });
  // Without any traffic. Longer than every operation.
  server.setTimeout(180_000);
  return server;
}

/** Only answers the startup check of the platform. It never reaches the service. */
export function createProbeServer(): Server {
  return createServer((request, response) => void replyToProbe(request, response));
}

async function replyToProbe(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await drain(request);
  if (response.destroyed) return;
  response.statusCode = request.method === 'GET' && request.url === '/readyz' ? 204 : 404;
  response.end();
}

async function reply(
  service: ManagerService,
  host: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { status, body } = await answer(service, host, request);
  await drain(request);
  if (response.destroyed) return;
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(body);
}

async function answer(
  service: ManagerService,
  host: string,
  request: IncomingMessage,
): Promise<{ status: number; body: string }> {
  try {
    const operation = requestedOperation(request, host);
    const call = decodeCall(operation, await readBody(request));
    // A closed sending side can also mean that the client is gone.
    const connected = (): boolean => !request.socket.destroyed && !request.socket.readableEnded;
    const body = canonicalJson(await service.execute(call, connected));
    if (Buffer.byteLength(body) > maxResponse) throw new ExecutionError('invalid');
    return { status: 200, body };
  } catch (error) {
    if (error instanceof NotDispatched || error instanceof ServiceSetupError)
      return { status: 422, body: canonicalJson({ error: 'not_dispatched' }) };
    if (error instanceof PublicationError) {
      return { status: rejectionStatus[error.code], body: canonicalJson({ error: error.code }) };
    }
    const code = error instanceof ExecutionError ? error.code : 'unavailable';
    return { status: errorStatus[code], body: canonicalJson({ error: code }) };
  }
}

/**
 * Refuses everything that a browser could send, even from a page that reaches
 * this address under another name. A repeated header is refused as well, because
 * two readers could choose different lines.
 */
function requestedOperation(request: IncomingMessage, host: string): string {
  const { headersDistinct: headers, method, url = '' } = request;
  const only = (name: string, value: string): boolean => {
    const values = headers[name];
    return values?.length === 1 && values[0] === value;
  };
  const browser = Object.keys(headers).some((name) => name === 'origin' || name.startsWith('sec-fetch-'));
  if (
    browser ||
    method !== 'POST' ||
    !only('host', host) ||
    !only('content-type', 'application/json') ||
    !only(protocolHeader, protocolVersion) ||
    !url.startsWith(prefix) ||
    url.includes('?')
  ) {
    throw new ExecutionError('access');
  }
  return url.slice(prefix.length);
}

/** Fails if the connection closes before the end of the body. */
async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Reads on without storing. Leaving the loop would close the connection
    // before the client can receive the error.
    if (size <= maxManagerRequest) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > maxManagerRequest) throw new ExecutionError('invalid');
  return Buffer.concat(chunks);
}
