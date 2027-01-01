/** A test operator's adapter. It uses the same page API but not the reference HTTP server. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { parseJson } from '@sacty/contracts/json';
import { isCommand, maxMessage, type Endpoint } from '../contract.js';

export async function alternate(upstream: Endpoint, port = 0) {
  const info = await upstream.describe();
  const host = '127.0.0.1';
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const refuse = () => {
      res.statusCode = 400;
      res.end('{}');
    };
    if (
      req.headers.host !== host + ':' + req.socket.localPort ||
      req.headers.origin !== undefined ||
      req.headers.authorization !== undefined ||
      req.headers.cookie !== undefined
    )
      return refuse();
    if (req.method === 'GET' && req.url === '/v1/connections/' + info.connection) {
      res.end(JSON.stringify(info));
      return;
    }
    const lookup = req.url === '/v1/operations/reconcile';
    if (
      req.method !== 'POST' ||
      (!lookup && req.url !== '/v1/operations') ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers['content-encoding'] !== undefined
    )
      return refuse();
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on('data', (part: Buffer) => {
      bytes += part.length;
      if (bytes > maxMessage) req.destroy();
      else chunks.push(part);
    });
    req.on('end', () => {
      try {
        const command = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (!isCommand(command) || (lookup && command.action !== 'replace')) return refuse();
        void upstream.invoke(command, lookup).then((reply) => res.end(JSON.stringify(reply)), refuse);
      } catch {
        refuse();
      }
    });
  });
  server.listen(port, host);
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('試験用リスナーがありません');
  return {
    port: addr.port,
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
