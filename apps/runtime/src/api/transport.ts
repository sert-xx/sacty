import { parseJson } from '@sacty/contracts/json';
import { apiPort, type ApiRoute } from '@sacty/contracts/services';
import { checkApiMethod } from '@sacty/domain/services';
import { outbound } from '@sacty/system/outbound';

export interface ApiCall {
  name: string;
  method: string;
  path: string;
  body?: string;
}
export interface Reply {
  status: number;
  text: string;
}
export const maxPayload = 1024 * 1024;
export async function read(input: AsyncIterable<Uint8Array | string>, max = maxPayload) {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const part of input) {
    const b = Buffer.from(part);
    total += b.length;
    if (total > max) throw new Error('too large');
    chunks.push(b);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

/** Only the deployment selects the origin, credentials and path prefix. */
export function endpoint(base: string, relative: string) {
  if (
    !relative.startsWith('/') ||
    relative.startsWith('//') ||
    relative.length > 16384 ||
    /[\s\\#\p{Cc}]/u.test(relative)
  )
    throw new Error('path');
  const queryAt = relative.indexOf('?');
  const path = queryAt < 0 ? relative : relative.slice(0, queryAt);
  if (
    /%(?:25|2f|5c|00|0a|0d)/i.test(path) ||
    decodeURIComponent(path)
      .split('/')
      .some((p) => p === '.' || p === '..')
  )
    throw new Error('path');
  // Parse only the registered destination as a URL. A caller can set neither the origin nor credentials.
  const url = new URL(base);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('destination');
  const prefix = url.pathname.replace(/\/+$/, '');
  url.pathname = prefix + path;
  url.search = queryAt < 0 ? '' : relative.slice(queryAt);
  if (!url.pathname.startsWith(prefix + '/')) throw new Error('path');
  for (const key of url.searchParams.keys())
    if (/^(_method|x-http-method-override|x-method-override)$/i.test(key)) throw new Error('method');
  return url;
}

export function checkCall(route: ApiRoute, call: ApiCall) {
  if (call.name !== route.name) throw new Error('service');
  checkApiMethod(call.method, route.write);
  if (call.body !== undefined) {
    if (['GET', 'HEAD'].includes(call.method) || Buffer.byteLength(call.body) > maxPayload)
      throw new Error('body');
    parseJson(call.body);
  }
  endpoint(route.url, call.path);
}
export function destination(route: ApiRoute, id: string) {
  if (route.route === 'disabled') return route.url;
  if (route.route === 'standard') {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('invalid session');
    return 'http://127.0.0.1:' + apiPort + '/v1/services/' + id + '/' + route.name;
  }
  if (
    route.route !== 'external' ||
    !route.proxy ||
    new URL(route.proxy).hostname !== '127.0.0.1' ||
    !route.proxy.startsWith('http://127.0.0.1:')
  )
    throw new Error('no proxy');
  return route.proxy;
}

/** Only the agent side constructs a loopback address from its own session ID. */
export async function request(route: ApiRoute, id: string, call: ApiCall): Promise<Reply> {
  return transmit(
    route,
    call,
    destination(route, id),
    30000,
    route.route === 'disabled' ? route.authorization : undefined,
  );
}

/** The sidecar takes its destination and authorization only from the installed registration. */
export async function forward(route: ApiRoute, call: ApiCall): Promise<Reply> {
  if (route.route !== 'standard' || !route.authorization) throw new Error('not configured');
  return transmit(route, call, route.url, 25000, route.authorization);
}

async function transmit(
  route: ApiRoute,
  call: ApiCall,
  base: string,
  timeout: number,
  authorization?: string,
): Promise<Reply> {
  checkCall(route, call);
  const url = endpoint(base, call.path);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (call.body !== undefined) headers['content-type'] = 'application/json';
  if (authorization) headers.authorization = authorization;
  const response = await outbound('service', route.url, () =>
    fetch(url, {
      method: call.method,
      headers,
      redirect: 'manual',
      ...(call.body !== undefined && { body: call.body }),
      signal: AbortSignal.timeout(timeout),
    }),
  );
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return { status: response.status, text: 'Redirect refused' };
  }
  let text = '';
  if (response.body) {
    try {
      text = await read(response.body);
    } catch {
      await response.body.cancel().catch(() => {});
      throw new Error('response too large');
    }
  }
  // Never expose request headers, raw transport errors, or reflected credentials.
  if (headers.authorization) {
    const encoded = headers.authorization.split(' ')[1];
    const secret = headers.authorization.startsWith('Basic ')
      ? Buffer.from(encoded, 'base64').toString('utf8').split(':').slice(1).join(':')
      : encoded;
    if ([secret, encoded].some((v) => v && text.includes(v))) throw new Error('private response');
  }
  return { status: response.status, text };
}
