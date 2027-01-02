import { request as requestHttp } from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import { request as requestHttps } from 'node:https';

import type { Secrets } from '@sacty/config/secrets';
import type { PageTarget } from '@sacty/contracts/config';
import { outbound } from '@sacty/system/outbound';
import { parseJson } from '@sacty/contracts/json';

import { PageError } from './error.js';

const timeoutMs = 12_000;
const maxAnswer = 4 * 1024 * 1024;
const mockAccount = { email: 'test@example.invalid', token: 'mock-only' };

/** The service states with these that it did not carry out the write. */
const conflicts: ReadonlySet<number> = new Set([409, 412]);
const rejections: ReadonlySet<number> = new Set([400, 401, 403, 404, 405, 413, 415, 422, 429]);

interface Answer {
  status: number;
  /** Only for an accepted request. */
  body?: unknown;
}

export interface PageClient {
  /** Undefined if the service does not find the resource. */
  find(path: string): Promise<unknown>;
  get(path: string): Promise<unknown>;
  /** Sent at most once. Fails with `unknown` unless the service certainly wrote nothing. */
  write(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown): Promise<unknown>;
}

export function pageOrigin(target: PageTarget): string {
  if (target.mock_url !== '') return target.mock_url;
  return target.provider === 'notion' ? 'https://api.notion.com' : target.site;
}

/**
 * The target must be valid, because its origin receives the credential. The
 * signal prevents a write, but it never interrupts one or the reads after it.
 */
export async function connect(target: PageTarget, secrets: Secrets, signal?: AbortSignal): Promise<PageClient> {
  return openClient(target.provider, pageOrigin(target), await credentials(target, secrets), signal);
}

export async function connectWiki(
  site: import('@sacty/contracts/services').ConfluenceSite,
  secrets: Secrets,
  signal?: AbortSignal,
): Promise<PageClient> {
  if (site.proxy) return openClient('confluence', site.proxy, {}, signal);
  const token = await resolve(site.token ?? '', secrets);
  return openClient(
    'confluence',
    site.url,
    { Authorization: 'Basic ' + Buffer.from(site.email + ':' + token).toString('base64') },
    signal,
  );
}

function openClient(
  provider: PageTarget['provider'],
  origin: string,
  auth: OutgoingHttpHeaders,
  signal?: AbortSignal,
): PageClient {
  const headers: OutgoingHttpHeaders = {
    Accept: 'application/json',
    'User-Agent': 'node',
    ...auth,
  };
  let written = false;
  const cancelled = (): boolean => !written && signal?.aborted === true;

  // Even a read after a write can be queued behind workers. Stop waiting for admission
  // on its own deadline, independently of the HTTP timeout and any caller cancellation.
  function waiting() {
    const deadline = AbortSignal.timeout(timeoutMs);
    return signal && !written ? AbortSignal.any([deadline, signal]) : deadline;
  }

  async function find(path: string): Promise<unknown> {
    if (cancelled()) throw new PageError('unreadable');
    let answer: Answer;
    try {
      answer = await outbound(provider, origin, () => exchange(new URL(origin + path), 'GET', headers), {
        signal: waiting(),
      });
    } catch {
      throw new PageError(written ? 'unknown' : 'unreadable');
    }
    if (answer.status === 404) return undefined;
    if (!accepted(answer.status)) throw new PageError('unreadable', undefined, answer.status);
    return answer.body;
  }

  return {
    find,
    async get(path) {
      const found = await find(path);
      if (found === undefined) throw new PageError('unreadable');
      return found;
    },
    async write(method, path, body) {
      if (cancelled()) throw new PageError('unreachable');
      let answer: Answer;
      try {
        const sent = { ...headers, 'Content-Type': 'application/json' };
        answer = await outbound(
          provider,
          origin,
          () => {
            written = true;
            return exchange(new URL(origin + path), method, sent, JSON.stringify(body));
          },
          { signal: waiting() },
        );
      } catch (error) {
        if (!written) throw new PageError('unreachable');
        throw error instanceof PageError ? error : new PageError('unknown');
      }
      if (accepted(answer.status)) return answer.body;
      if (conflicts.has(answer.status)) throw new PageError('changed');
      throw new PageError(rejections.has(answer.status) ? 'rejected' : 'unknown', undefined, answer.status);
    },
  };
}

/** Reads one value from an answer, whose shape is never trusted. */
export function field(value: unknown, ...path: readonly string[]): unknown {
  let found = value;
  for (const name of path) {
    if (typeof found !== 'object' || found === null || !Object.hasOwn(found, name)) return undefined;
    found = (found as Record<string, unknown>)[name];
  }
  return found;
}

async function credentials(target: PageTarget, secrets: Secrets): Promise<OutgoingHttpHeaders> {
  const mock = target.mock_url !== '';
  const token = mock ? mockAccount.token : await resolve(target.secret, secrets);
  if (target.provider === 'notion') {
    return { Authorization: `Bearer ${token}`, 'Notion-Version': '2026-12-01' };
  }
  const account = `${mock ? mockAccount.email : target.email}:${token}`;
  return { Authorization: `Basic ${Buffer.from(account).toString('base64')}` };
}

async function resolve(ref: string, secrets: Secrets): Promise<string> {
  let token: string;
  try {
    token = await secrets(ref);
  } catch {
    throw new PageError('secret');
  }
  // Any other character would only fail later, while a write is being sent.
  if (!/^[!-~]+$/.test(token)) throw new PageError('secret');
  return token;
}

function accepted(status: number): boolean {
  return status === 200 || status === 201;
}

/**
 * Uses a new connection and never repeats or redirects the request. Either
 * could write twice or give the credential to another host.
 */
function exchange(url: URL, method: string, headers: OutgoingHttpHeaders, body?: string): Promise<Answer> {
  const secure = url.protocol === 'https:';
  const options = { method, headers, agent: false, signal: AbortSignal.timeout(timeoutMs) };
  const request = secure ? requestHttps(url, options) : requestHttp(url, options);

  // Nothing leaves this host before the connection is ready. Without proof of
  // that, a failed request counts as possibly sent.
  let unsent = false;
  request.once('socket', (socket) => {
    if (!socket.connecting) return;
    unsent = true;
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      unsent = false;
    });
  });

  return new Promise((settle, fail) => {
    request.once('response', (response) => settle(receive(response)));
    request.on('error', () => fail(new PageError(unsent ? 'unreachable' : 'unknown')));
    request.end(body);
  });
}

async function receive(response: IncomingMessage): Promise<Answer> {
  const status = response.statusCode ?? 0;
  if (!accepted(status)) {
    // The text of an error can repeat the request, so nobody reads it.
    response.destroy();
    return { status };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxAnswer) throw new Error('公開先の応答が大きすぎます');
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  return { status, body: parseJson(text) };
}
