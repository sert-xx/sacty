import type { ServerResponse } from 'node:http';

import { describeFailure } from '@sacty/application/errors';
import type { FailureKind } from '@sacty/application/errors';
import type { ErrorResponse } from '@sacty/contracts/task';

import { AccessError } from '../identity.js';

export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
}

/** A request that cannot become a call of the application. The message is for people. */
export class RequestError extends Error {
  readonly status: 400 | 404 | 412 | 413 | 415;

  constructor(status: RequestError['status'], message: string) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
  }
}

/** Sent with every response. The console loads its scripts and styles from files of this origin only. */
const protection: Readonly<Record<string, string>> = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const statuses: Readonly<Record<FailureKind, number>> = {
  invalid: 400,
  not_found: 404,
  conflict: 409,
  internal: 500,
  unavailable: 503,
  timeout: 504,
};

export function json(status: number, value: unknown): Reply {
  return {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(value),
  };
}

export function plain(body: string, headers: Readonly<Record<string, string>> = {}): Reply {
  return { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers }, body };
}

export function empty(status: number): Reply {
  return { status, headers: {}, body: '' };
}

export function wrongMethod(allowed: readonly string[]): Reply {
  const { headers, ...reply } = refusal(405, 'この接続先では使えない操作です');
  const methods = allowed.flatMap((method) => (method === 'GET' ? ['GET', 'HEAD'] : [method]));
  return { ...reply, headers: { ...headers, Allow: methods.join(', ') } };
}

/** Never contains the original error, which may hold paths, addresses or a secret. */
export function failure(error: unknown): Reply {
  if (error instanceof RequestError || error instanceof AccessError) {
    return refusal(error.status, error.message);
  }
  const { kind, message } = describeFailure(error);
  return refusal(statuses[kind], message);
}

/** The mark tells this explanation from an answer that a proxy gives in the same form. */
function refusal(status: number, error: string): Reply {
  const body: ErrorResponse = { error };
  const { headers, ...reply } = json(status, body);
  return { ...reply, headers: { ...headers, 'X-Sacty-Error': '1' } };
}

export function send(response: ServerResponse, { status, headers, body }: Reply): void {
  response.statusCode = status;
  for (const [name, value] of Object.entries({ ...protection, ...headers })) response.setHeader(name, value);
  // Node.js leaves out the body in response to HEAD, but then does not add the length.
  if (status !== 204) response.setHeader('Content-Length', Buffer.byteLength(body));
  response.end(body);
}
