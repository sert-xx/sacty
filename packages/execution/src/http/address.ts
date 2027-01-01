import type { Backend as BackendConfig } from '@sacty/contracts/config';

import { ExecutionError } from '../errors.js';

/** The host name of every request over a Unix socket. */
export const socketHost = 'kouba.local';

/** Where a manager listens. The host is the exact value of the Host header. */
export type ManagerAddress =
  | { kind: 'socket'; host: typeof socketHost; path: string }
  | { kind: 'loopback'; host: string; ip: string; port: number };

// A literal address needs no name lookup, which could lead to another host.
const loopbackPattern = /^http:\/\/((127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4}))$/;

export function managerAddress(config: BackendConfig): ManagerAddress {
  if (config.kind !== 'manager' || config.workspace !== 'task') throw new ExecutionError('configuration');
  if (config.socket) {
    if (config.base_url) throw new ExecutionError('configuration');
    return { kind: 'socket', host: socketHost, path: config.socket };
  }
  const [, host = '', address = '', digits = ''] = loopbackPattern.exec(config.base_url ?? '') ?? [];
  const port = Number(digits);
  if (port < 1 || port > 65535) throw new ExecutionError('configuration');
  return { kind: 'loopback', host, ip: address === '[::1]' ? '::1' : address, port };
}
