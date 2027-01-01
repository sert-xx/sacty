import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { parseJson } from '@sacty/contracts/json';
import { isCommand, maxMessage, type Command, type Endpoint } from './contract.js';

const host = '127.0.0.1';
const operations = '/v1/operations';
const verify = '/v1/operations/reconcile';
const description = (connection: string) => '/v1/connections/' + connection;
const json = 'application/json';

async function read(message: IncomingMessage): Promise<unknown> {
  if (message.headers['content-type'] !== json || message.headers['content-encoding'] !== undefined)
    throw new Error('応答の形式が違います');
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of message) {
    bytes += part.length;
    if (bytes > maxMessage) throw new Error('操作のデータが大きすぎます');
    parts.push(part);
  }
  return parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
}

function respond(response: ServerResponse, status: number, body?: unknown) {
  response.writeHead(status, { 'Content-Type': json, 'Cache-Control': 'no-store', Connection: 'close' });
  response.end(body === undefined ? '{}' : JSON.stringify(body));
}

/** No arbitrary bind address, forwarding headers, administrative route or browser access. */
export async function listen(endpoint: Endpoint, port = 0) {
  return listenFor(endpoint, isCommand, port);
}

export async function listenFor<T extends { action: string }>(
  endpoint: {
    describe(): { connection: string } | Promise<{ connection: string }>;
    invoke(command: T, reconcile: boolean): Promise<unknown>;
  },
  valid: (input: unknown) => input is T,
  port: number,
) {
  const info = await endpoint.describe();
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, (req, res) => {
    const { method, url, headers, socket } = req;
    if (
      socket.remoteAddress !== host ||
      headers.host !== host + ':' + socket.localPort ||
      headers.origin !== undefined ||
      headers.authorization !== undefined ||
      headers.cookie !== undefined
    ) {
      respond(res, 403);
    } else if (method === 'GET' && url === description(info.connection)) {
      respond(res, 200, info);
    } else if (method === 'POST' && (url === operations || url === verify)) {
      void read(req).then(
        async (value) => {
          if (!valid(value) || (url === verify && value.action !== 'replace')) return respond(res, 400);
          try {
            respond(res, 200, await endpoint.invoke(value, url === verify));
          } catch {
            // A write may be in progress. Do not log or echo the original exception.
            respond(res, 502);
          }
        },
        () => respond(res, 400),
      );
    } else respond(res, 404);
  });
  server.listen({ host, port, exclusive: true });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== host) {
    server.close();
    throw new Error('ローカル接続を開始できません');
  }
  return {
    port: address.port,
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

/** Both proxy modes accept only a port. An operator cannot accidentally point a worker at a Pod IP. */
export function loopback<T = Command>(connection: string, port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('利用口のポートが不正です');
  async function call(path: string, data?: T): Promise<unknown> {
    const body = data && JSON.stringify(data);
    if (body && Buffer.byteLength(body) > maxMessage) throw new Error('操作のデータが大きすぎます');
    const signal = AbortSignal.timeout(60_000);
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: host,
          port,
          path,
          agent: false,
          method: body ? 'POST' : 'GET',
          signal,
          headers: {
            Accept: json,
            ...(body && { 'Content-Type': json, 'Content-Length': Buffer.byteLength(body) }),
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.destroy();
            reject(new Error('接続または操作を拒否されました'));
            return;
          }
          resolve(read(res));
        },
      );
      req.once('error', reject);
      req.end(body);
    });
  }
  return {
    describe: () => call(description(connection)),
    invoke: (command: T, reconcile: boolean) => call(reconcile ? verify : operations, command),
  };
}

export type Channel = {
  describe(): unknown;
  invoke(command: Command, reconcile: boolean): Promise<unknown>;
};
