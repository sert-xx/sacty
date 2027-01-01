import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

import type { ConsoleService } from '@sacty/application/service';

import { createHandler } from '../../src/http.js';
import type { HandlerOptions } from '../../src/http.js';
import { createGate } from '../../src/identity.js';
import type { AuthSettings } from '../../src/identity.js';

export const token = 'synthetic-access-token-for-tests';
export const admin = 'synthetic-admin-token-for-tests';
const proof = 'synthetic-proxy-proof-for-tests';
const origin = 'https://factory.test';

export const local: AuthSettings = { mode: 'local', token, admin };
export const oidc: AuthSettings = {
  mode: 'oidc-proxy',
  origin,
  issuer: 'https://issuer.test/tenant',
  proof,
  admin,
};

export type Headers = Record<string, string | string[]>;

export const localHeaders: Headers = { Authorization: `Bearer ${token}` };

/** What the proxy sends for a person who has logged in. */
export function loginHeaders(subject: string): Headers {
  return {
    Host: 'factory.test',
    Origin: origin,
    'X-Sacty-Proxy-Token': proof,
    'X-Sacty-Subject': subject,
    'X-Sacty-Name': 'Person',
  };
}

/** Every operation that a test does not expect fails the request. */
export function service(operations: Partial<ConsoleService>): ConsoleService {
  const unexpected = async (): Promise<never> => assert.fail('unexpected operation');
  return {
    create: unexpected,
    learn: unexpected,
    develop: unexpected,
    diagnoseRepository: unexpected,
    inbox: unexpected,
    poll: unexpected,
    subscribe: unexpected,
    previewSubscription: unexpected,
    changeRule: unexpected,
    retryIssue: unexpected,
    importTicket: unexpected,
    confirmReport: unexpected,
    audit: unexpected,
    assess: unexpected,
    operations: unexpected,
    startOperation: unexpected,
    decideOperation: unexpected,
    reassign: unexpected,
    startBundle: unexpected,
    approveBundle: unexpected,
    retryCombination: unexpected,
    reviewPull: unexpected,
    refreshReview: unexpected,
    postReview: unexpected,
    reconcileReview: unexpected,
    repairPull: unexpected,
    stopReviewPost: unexpected,
    collectRepair: unexpected,
    appendRepair: unexpected,
    survey: unexpected,
    act: unexpected,
    get: unexpected,
    list: unexpected,
    rows: unexpected,
    olderRows: unexpected,
    detail: unexpected,
    comparisons: unexpected,
    patch: unexpected,
    patchAt: unexpected,
    recall: unexpected,
    annotate: unexpected,
    artifact: unexpected,
    sharing: unexpected,
    current: unexpected,
    previewProject: unexpected,
    projectContext: unexpected,
    snapshotContext: unexpected,
    decisionChanges: unexpected,
    proposeKnowledge: unexpected,
    contextFiles: unexpected,
    editContext: unexpected,
    projectSettings: unexpected,
    editProject: unexpected,
    previewPage: unexpected,
    publishPage: unexpected,
    reconcilePage: unexpected,
    releasePage: unexpected,
    step: unexpected,
    work: unexpected,
    ...operations,
  };
}

/** Records the name and the arguments of every call, without the signal. */
export function recorder(result: unknown): { calls: unknown[][]; service: ConsoleService } {
  const calls: unknown[][] = [];
  const recorded = new Proxy(service({}), {
    get:
      (_, name) =>
      async (...args: unknown[]): Promise<unknown> => {
        calls.push([name, ...args.filter((arg) => !(arg instanceof AbortSignal))]);
        return result;
      },
  });
  return { calls, service: recorded };
}

/** Writes an exported console with the given additional files. */
export async function webRoot(t: TestContext, files: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'sacty-web-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries({ 'index.html': '<p>console</p>', ...files })) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  return root;
}

export interface Exchange {
  /** A method and a path, which is sent exactly as given. */
  line: string;
  headers?: Headers;
  /** Sent as it is if it is a text or bytes, and as JSON otherwise. */
  body?: unknown;
  signal?: AbortSignal;
}

export interface Received {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export type Send = (exchange: Exchange) => Promise<Received>;

export interface StartOptions extends Partial<Omit<HandlerOptions, 'gate'>> {
  settings?: AuthSettings;
}

/** Starts a real server on this machine. */
export async function start(t: TestContext, options: StartOptions = {}): Promise<Send> {
  const { settings = local, ...rest } = options;
  const server = createServer(
    createHandler({
      service: service({}),
      gate: createGate(settings),
      webRoot: rest.webRoot ?? (await webRoot(t)),
      ...rest,
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return (exchange) => send(port, exchange);
}

function send(port: number, { line, headers = {}, body, signal }: Exchange): Promise<Received> {
  const [method, target] = line.split(' ');
  const type: Headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path: target,
        agent: false,
        headers: { ...type, ...headers },
        ...(signal && { signal }),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text });
        });
      },
    );
    outgoing.on('error', reject);
    if (body === undefined) outgoing.end();
    else outgoing.end(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body));
  });
}
