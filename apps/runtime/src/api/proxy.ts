import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { apiPort } from '@sacty/contracts/services';
import { loadSession, proxyReady } from './session.js';
import { read, request } from './transport.js';

/** The sidecar binds to loopback only. Its own tmpfs is not mounted into the agent. */
export async function handleProxy(req: IncomingMessage, res: ServerResponse) {
  const match = /^\/v1\/services\/([0-9a-f]{32})\/([a-z0-9._-]+)(\/.*)$/i.exec(req.url ?? '');
  if (
    !match ||
    req.headers.host !== '127.0.0.1:' + apiPort ||
    req.headers.authorization ||
    req.headers.cookie ||
    req.headers.origin
  )
    throw new Error('private endpoint');
  const [, id, name, path] = match;
  const session = await loadSession(id);
  const route = session.connections.find((c) => c.name === name);
  if (!route || route.route !== 'standard' || !route.authorization) throw new Error('not configured');
  const method = req.method ?? '';
  const body = await read(req);
  const result = await request(route, id, { name, method, path, ...(body && { body }) }, true);
  res.writeHead(result.status, { 'content-type': 'application/json' });
  res.end(result.text);
}
export async function serveProxy(seconds: number, stop: AbortSignal) {
  if (!(seconds >= 1)) throw new Error('lifetime');
  const server = createServer((req, res) => {
    void handleProxy(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502);
      res.end('Service unavailable');
    });
  });
  server.listen(apiPort, '127.0.0.1');
  await once(server, 'listening');
  try {
    await writeFile(proxyReady, 'ready', { mode: 0o600 });
    const deadline = AbortSignal.any([stop, AbortSignal.timeout(seconds * 1000)]);
    if (!deadline.aborted) await once(deadline, 'abort');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
