import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';

import { maxResponse } from '@sacty/contracts/job';
import { parseJson } from '@sacty/contracts/json';

import { ExecutionError } from '../errors.js';

export interface HttpCall {
  method: 'DELETE' | 'GET' | 'POST' | 'PUT';
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  /** Connects to this Unix socket instead of the host in the URL. */
  socket?: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface HttpReply {
  status: number;
  /** One item for each header line. Repeated lines are ambiguous. */
  contentTypes: readonly string[];
  body: Buffer;
}

// Own agents ignore the proxy settings of the process. A request can contain
// credentials. Without reuse, a lost connection affects only one request.
const httpAgent = new HttpAgent({ keepAlive: false });
const httpsAgent = new HttpsAgent({ keepAlive: false });

/** Sends one request. Redirects are returned to the caller and never followed. */
export async function sendRequest(call: HttpCall): Promise<HttpReply> {
  const timeout = AbortSignal.timeout(call.timeoutMs);
  const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;
  let response: IncomingMessage;
  let body: Buffer | undefined;
  try {
    response = await open(call, signal);
    body = await readReply(response);
  } catch {
    // The cause can contain an address or a header value.
    throw new ExecutionError('unavailable');
  }
  if (body === undefined) throw new ExecutionError('invalid');
  return {
    status: response.statusCode ?? 0,
    contentTypes: response.headersDistinct['content-type'] ?? [],
    body,
  };
}

function open(call: HttpCall, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const secure = call.url.startsWith('https:');
    const send: typeof httpsRequest = secure ? httpsRequest : httpRequest;
    const request = send(
      call.url,
      {
        agent: secure ? httpsAgent : httpAgent,
        method: call.method,
        headers: call.headers,
        maxHeaderSize: 32 * 1024,
        signal,
        ...(call.socket === undefined ? {} : { socketPath: call.socket }),
      },
      resolve,
    );
    // Stays attached, because the connection can also fail after the reply.
    request.on('error', reject);
    request.end(call.body);
  });
}

/** Fails if the connection closes early. Returns undefined if the body is too large. */
async function readReply(response: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Leaving the loop also closes the connection.
    if (size > maxResponse) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Rejects invalid UTF-8. Replacing it would make different documents equal. */
export function decodeJson(data: Uint8Array): unknown {
  return parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
}
