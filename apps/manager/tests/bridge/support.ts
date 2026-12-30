import { once } from 'node:events';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

import type { Backend } from '@sacty/contracts/backend';
import type { Check, Request, Spec } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import { HttpBackend } from '@sacty/execution/http';

import { createBridgeServer } from '../../src/bridge/server.js';
import { image } from '../support.js';

export const token = 'synthetic-bridge-token-only';
export const attempt: Spec = { id: '1'.repeat(32), image, stage: 'verify', ttl_seconds: 90 };
export const path = `/v1/attempts/${attempt.id}`;

export const check: Check = {
  command: ['node', '--test'],
  exit: 0,
  output: 'proof',
  truncated: false,
  duration_ms: 1,
};

export const verification: Request = {
  version: 1,
  id: attempt.id,
  stage: 'verify',
  timeout_seconds: 20,
  files: {},
  context: { rules: [], skills: {} },
  agent: { provider: '' },
  input: { title: '', request: '', criteria: [] },
  checks: [['node', '--test']],
};

/** Returns the port. */
export async function start(t: TestContext, target: Backend): Promise<number> {
  const { signal } = new AbortController();
  const server = createBridgeServer({ config: { kind: 'docker', image }, target, token, signal });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/** The client that a controller uses for a separate execution service. */
export function client(address: string, secret = token, worker = image): HttpBackend {
  const config = { kind: 'http', image: worker, base_url: `http://${address}`, secret: 'service' } as const;
  return new HttpBackend(config, async () => secret);
}

export function headers(stage: Stage = 'verify'): string[] {
  return [
    'Host: runtime.example',
    `Authorization: Bearer ${token}`,
    `X-Kouba-Stage: ${stage}`,
    `X-Kouba-Image: ${image}`,
    'X-Kouba-TTL: 90',
    'Content-Type: application/json',
  ];
}

/** Sends exact header lines. An HTTP client would correct them. */
export async function send(
  port: number,
  line: string,
  lines: readonly string[] = headers(),
  body = '',
): Promise<string> {
  const length = Buffer.byteLength(body);
  const head = [`${line} HTTP/1.1`, ...lines, `Content-Length: ${length}`, 'Connection: close'];
  const socket = connect({ port, host: '127.0.0.1' });
  const chunks: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => chunks.push(chunk));
  socket.write(`${head.join('\r\n')}\r\n\r\n${body}`);
  await once(socket, 'end');
  socket.destroy();
  return Buffer.concat(chunks).toString();
}
