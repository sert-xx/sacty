import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { connect } from 'node:net';

import { ApplicationError } from '@sacty/application/errors';

import type { Address } from './access.js';

export interface Listener {
  /** Returns the address in use, which differs from the given one for port zero. */
  listen(address: Address): Promise<Address>;
  /** Never resolves. Rejects if the server fails after it has started. */
  readonly failed: Promise<never>;
  /** Lets current replies finish for the given time and starts no further one. */
  close(timeoutMs: number): Promise<void>;
}

export function createListener(handler: RequestListener): Listener {
  const failure = Promise.withResolvers<never>();
  // It can fail at a time when nobody waits for it.
  failure.promise.catch(() => undefined);
  const drained = Promise.withResolvers<void>();
  let replies = 0;
  let closing = false;

  const server = createServer(
    {
      headersTimeout: 5_000,
      requestTimeout: 90_000,
      connectionsCheckingInterval: 5_000,
      keepAliveTimeout: 60_000,
      maxHeaderSize: 32 * 1024,
    },
    (request, response) => {
      if (closing) {
        // An open connection can still send a request. Do not begin work that
        // is about to be interrupted.
        response.writeHead(503, { Connection: 'close' }).end();
        return;
      }
      replies += 1;
      response.once('close', () => {
        replies -= 1;
        if (closing && replies === 0) drained.resolve();
      });
      handler(request, response);
    },
  );
  // Without any traffic. Longer than every operation.
  server.setTimeout(180_000);

  return {
    failed: failure.promise,
    async listen({ host, port }) {
      try {
        if (process.platform === 'darwin' && host === '127.0.0.1' && port !== 0) {
          await checkLoopbackPort(port);
        }
        server.listen({ host, port });
        await once(server, 'listening');
      } catch {
        throw new ApplicationError(
          'invalid',
          `待ち受け先のポート ${port} を使えません。ほかの Sacty が起動していないか確認するか、up は --port、serve は -listen で別のポートを指定してください`,
        );
      }
      server.on('error', () => failure.reject(stopped()));
      const address = server.address();
      // Only a server on a socket file has an address of another type.
      if (address === null || typeof address === 'string') throw stopped();
      return { host: address.address, port: address.port };
    },
    async close(timeoutMs) {
      closing = true;
      if (!server.listening) return;
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      if (replies === 0) drained.resolve();
      const timer = setTimeout(() => drained.resolve(), timeoutMs);
      await drained.promise;
      clearTimeout(timer);
      // Browsers keep unused connections open, which would delay the end.
      server.closeAllConnections();
      await closed;
    },
  };
}

// On macOS a successful loopback bind can shadow an existing wildcard listener.
// Check just this local endpoint, without sending a request or the access key.
async function checkLoopbackPort(port: number): Promise<void> {
  const socket = connect(port, '127.0.0.1');
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(1_000) });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED') return;
    throw error;
  } finally {
    socket.destroy();
  }
  throw new Error('port in use');
}

function stopped(): ApplicationError {
  return new ApplicationError('external', '待ち受けを続けられません。起動し直してください');
}
