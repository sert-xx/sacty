import { createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { maxRequest } from '@sacty/contracts/job';

import { limited } from './limit.js';
import { receive } from './message.js';

/** Leaves time to answer after the slowest operation, which fetches a source. */
const connectionMs = 67_000;
const maxConnections = 4;
/** One byte more than a request, for the operation of a single attempt. */
const maxMessage = maxRequest + 1;
/** Time for the commands of an attempt to end and for its directories to go. */
const graceMs = 3_000;

export interface Service {
  /** Resolves to the reply, or to undefined for a connection that gets none. */
  answer(message: Buffer): Promise<string | undefined>;
  /** Resolves once no attempt is running any more. Never rejects. */
  idle(): Promise<void>;
}

export interface ListenOptions {
  /** The path of the socket. An existing file is never replaced. */
  path: string;
  /** The server ends by itself after this time. */
  seconds: number;
  signal: AbortSignal;
}

/**
 * Serves until the time is over or the signal ends. Only then the attempts are
 * interrupted. They never depend on the connection that submitted them.
 */
export async function listen(
  { path, seconds, signal }: ListenOptions,
  open: (signal: AbortSignal) => Service,
): Promise<void> {
  if (signal.aborted) return;
  let service: Service | undefined;
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    if (service) void respond(socket, service);
  });
  server.maxConnections = maxConnections;
  try {
    await limited(signal, seconds * 1000, (lifetime) => {
      service = open(lifetime);
      return new Promise<void>((resolve, reject) => {
        lifetime.addEventListener('abort', () => resolve(), { once: true });
        server.on('error', reject);
        listenPrivately(server, path);
      });
    });
  } finally {
    server.close();
    for (const socket of sockets) socket.destroy();
    if (service) await settled(service);
  }
}

/** Changing the mode afterwards would leave a moment in which others can connect. */
function listenPrivately(server: Server, path: string): void {
  const previous = process.umask(0o177);
  try {
    server.listen(path);
  } finally {
    process.umask(previous);
  }
}

async function respond(socket: Socket, service: Service): Promise<void> {
  const timer = setTimeout(() => socket.destroy(), connectionMs);
  socket.once('close', () => {
    clearTimeout(timer);
  });
  try {
    const reply = await service.answer(await receive(socket, maxMessage));
    if (reply === undefined) socket.destroy();
    else socket.end(reply);
  } catch {
    // The reason can quote the message. The client only sees a missing reply.
    socket.destroy();
  }
}

async function settled(service: Service): Promise<void> {
  const grace = new AbortController();
  await Promise.race([service.idle(), sleep(graceMs, undefined, { signal: grace.signal })]);
  grace.abort();
}
