import { once } from 'node:events';
import { lstat, mkdir, unlink } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createConnection } from 'node:net';
import type { ListenOptions } from 'node:net';
import { dirname } from 'node:path';

import type { ManagerAddress } from '@sacty/execution/http/address';
import { privateSocketDirectory } from '@sacty/execution/http/socket';

const shutdownMs = 8_000;

export async function listen(server: Server, address: ManagerAddress): Promise<void> {
  if (address.kind === 'loopback') {
    await bind(server, { host: address.ip, port: address.port });
    return;
  }
  const { path } = address;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 }).catch(() => undefined);
  if (!(await privateSocketDirectory(path))) {
    throw new Error('専用のソケット用ディレクトリを 0700 で用意してください');
  }
  await removeStaleSocket(path);
  await bind(server, { path });
}

/** For platform checks, which connect to the address of the pod. */
export async function listenForProbes(server: Server, port: number): Promise<void> {
  await bind(server, { host: '0.0.0.0', port });
}

async function bind(server: Server, options: ListenOptions): Promise<void> {
  try {
    server.listen(options);
    await once(server, 'listening');
  } catch {
    throw new Error('Manager の待ち受け先を使えません。ほかの Manager が起動していないか確認してください');
  }
}

/**
 * Only removes a socket that nothing accepts on, as an interrupted manager
 * leaves it. Any other file stays, and listening then fails.
 */
async function removeStaleSocket(path: string): Promise<void> {
  const before = await lstat(path).catch(() => undefined);
  if (before?.isSocket() !== true || !(await refusesConnections(path))) return;
  const after = await lstat(path).catch(() => undefined);
  // Another manager may have replaced it. A new file can reuse the number.
  if (after?.ino === before.ino && after.ctimeMs === before.ctimeMs) await unlink(path);
}

function refusesConnections(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = createConnection({ path, timeout: 1_000 });
    const finish = (refused: boolean): void => {
      client.destroy();
      resolve(refused);
    };
    client.once('connect', () => finish(false));
    client.once('timeout', () => finish(false));
    client.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
  });
}

/** Lets current replies finish for a short time. */
export async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  const timer = setTimeout(() => server.closeAllConnections(), shutdownMs);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  clearTimeout(timer);
}
