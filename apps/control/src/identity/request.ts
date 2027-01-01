import { localhost } from '@sacty/config/secrets';

import type { AuthSettings } from './settings.js';

/** The parts of an incoming HTTP request that decide who sent it. */
export interface GateRequest {
  method?: string | undefined;
  /** Unlike the parsed headers, these keep every repeated value. */
  rawHeaders: readonly string[];
  socket: {
    localAddress?: string | undefined;
    remoteAddress?: string | undefined;
  };
}

/** The message can be shown to the caller. It never contains a received value. */
export class AccessError extends Error {
  readonly status: 401 | 403;

  constructor(status: 401 | 403, message: string) {
    super(message);
    this.name = 'AccessError';
    this.status = status;
  }
}

/** Returns every value of a header. The name must be in lower case. */
export function headerValues(request: GateRequest, name: string): string[] {
  return request.rawHeaders.filter(
    (_, index, raw) => index % 2 === 1 && raw[index - 1]?.toLowerCase() === name,
  );
}

export function isRead(request: GateRequest): boolean {
  return request.method === 'GET' || request.method === 'HEAD';
}

/**
 * Rejects other sites and other routes to this process. Forwarded headers are
 * never consulted, because any caller can write them.
 */
export function checkSource(request: GateRequest, settings: AuthSettings, page: boolean): void {
  const hosts = headerValues(request, 'host');
  const [host = ''] = hosts;
  const expected = settings.mode === 'local' ? localOrigin(host) : settings.origin;
  const scheme = settings.mode === 'local' ? 'http://' : 'https://';
  const origins = headerValues(request, 'origin');
  const oidc = settings.mode === 'oidc-proxy';
  const allowed =
    hosts.length === 1 &&
    scheme + host === expected &&
    origins.length <= 1 &&
    origins.every((origin) => origin === expected) &&
    // The browser adds the cookie of the proxy by itself, so a change must also
    // prove that it comes from this site.
    (!oidc || isRead(request) || origins.length === 1) &&
    // Another site may lead a person to a page, but never to the API.
    (!headerValues(request, 'sec-fetch-site').includes('cross-site') || (page && isNavigation(request))) &&
    (settings.mode === 'service' || isLoopback(request));
  if (!allowed) throw new AccessError(403, '設定された接続先からアクセスしてください');
}

/** Returns nothing unless the host is a plain name or address of this machine. */
function localOrigin(host: string): string | undefined {
  const origin = `http://${host}`;
  if (!URL.canParse(origin)) return undefined;
  const url = new URL(origin);
  const local = url.host === host && localhost(url.hostname.replace(/^\[|\]$/g, ''));
  return local ? origin : undefined;
}

/** A link on another site and the return from its login page are such navigations. */
function isNavigation(request: GateRequest): boolean {
  return (
    isRead(request) &&
    headerValues(request, 'sec-fetch-mode').join() === 'navigate' &&
    headerValues(request, 'sec-fetch-dest').join() === 'document'
  );
}

function isLoopback({ socket }: GateRequest): boolean {
  return localhost(socket.remoteAddress ?? '') && localhost(socket.localAddress ?? '');
}
