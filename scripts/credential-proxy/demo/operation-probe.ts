import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from '@sacty/contracts/digest';
import type { Registration } from '@sacty/contracts/operations';
import { fieldDestination } from '@sacty/domain/operations';
import { isFieldCommand, jsonField } from '@sacty/integrations/operations/field';
import { listenFor } from '@sacty/integrations/operations/http';

const resource = 'http://127.0.0.1:14682/row/7';
const field = 'status';
const name = 'stock';
const destination = fieldDestination(resource, field);
const token = 'synthetic-operation-sample';
const registration: Registration = {
  route: 'external',
  project: 'inventory',
  backend: 'demo',
  label: '在庫',
  effect: '公開',
  adapter: 'json-field',
  resource,
  field,
};
if (process.argv[2] === 'sidecar') {
  await delay(950);
  await listenFor(jsonField(name, registration, token, Date.now() + 90000), isFieldCommand, 14673);
} else if (process.argv[2] === 'operate') {
  // In this test image only: provision direct access and an isolated service in the operation namespace.
  process.env['SACTY_OPERATION_TOKEN_' + digest([name, destination]).toUpperCase()] = token;
  let count = 0;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.ok(req.url === '/row/7' || req.url === '/row/8');
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: count ? '"2"' : '"1"' });
      res.end(JSON.stringify({ status: count ? 'closed' : 'open', other: 'ignored' }));
      return;
    }
    assert.equal(req.method, 'PATCH');
    assert.equal(++count, 1);
    assert.equal(req.headers['if-match'], '"1"');
    if (req.url === '/row/7') assert.equal(req.headers['idempotency-key'], digest('one order'));
    else assert.match(String(req.headers['idempotency-key']), /^[0-9a-f]{64}$/);
    void json(req).then((body) => {
      assert.deepEqual(body, { status: 'closed' });
      res.writeHead(204);
      res.end();
    });
  });
  server.listen(14682, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
}
