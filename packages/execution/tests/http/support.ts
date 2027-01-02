import { once } from 'node:events';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, RequestListener, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Request, Spec } from '@sacty/contracts/job';
import { ExecutionError } from '../../src/errors.js';

export const image = 'worker:test';
export const commit = 'a'.repeat(40);

export const attempt: Spec = { id: '1'.repeat(32), image, stage: 'verify', ttl_seconds: 90 };
export const bound: Spec = { ...attempt, runtime: '2'.repeat(32), instance: 'instance-1' };

export function request(spec: Spec): Request {
  return {
    version: 1,
    id: spec.id,
    stage: spec.stage,
    timeout_seconds: 20,
    files: {},
    context: { rules: [], skills: {} },
    agent: { provider: '' },
    input: { title: '', request: '', criteria: [] },
    checks: [['node', '--test']],
    ...(spec.runtime === undefined ? {} : { workspace: { digest: 'b'.repeat(64) } }),
  };
}

export function apiRequest(spec: Spec): Request {
  const job = request(spec);
  delete job.checks;
  job.agent = { provider: 'codex' };
  job.credential = { mode: 'api-key', value: 'synthetic' };
  job.input = {
    title: '更新',
    request: '在庫の表示を変更してください',
    criteria: [],
    mode: 'ask',
    services: [{ project: 'stock', name: 'wiki', url: 'https://wiki.example.invalid', write: true }],
  };
  return job;
}

export function failure(code: string): (error: unknown) => boolean {
  return (error) => error instanceof ExecutionError && error.code === code && error.cause === undefined;
}

export interface Received {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

/** Records every request and answers it with the given function. */
export function recorder(
  received: Received[],
  respond: (response: ServerResponse, request: Received) => void,
): RequestListener {
  return (incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const { method, url, headers } = incoming;
      const item = { method, url, headers, body: Buffer.concat(chunks).toString() };
      received.push(item);
      respond(response, item);
    });
  };
}

export function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function start(t: TestContext, listener: RequestListener, target: string | number): Promise<Server> {
  const server = createServer(listener);
  if (typeof target === 'string') server.listen(target);
  else server.listen(target, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return server;
}

/** Returns the base URL. */
export async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const { port } = (await start(t, listener, 0)).address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

export async function serveSocket(t: TestContext, listener: RequestListener): Promise<string> {
  const path = join(await privateDirectory(t), 'api.sock');
  await start(t, listener, path);
  return path;
}

export async function privateDirectory(t: TestContext, mode = 0o700): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'sacty-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await chmod(directory, mode);
  return directory;
}
