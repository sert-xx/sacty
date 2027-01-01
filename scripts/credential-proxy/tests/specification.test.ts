import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseYaml, type Node } from '@sacty/config/load/yaml';
import { namePattern } from '@sacty/contracts/config';
import { digest, sha256 } from '@sacty/contracts/digest';
import { createPages } from '@sacty/integrations/pages';
import { renderStorage } from '@sacty/integrations/pages/storage';

import { describe, failures, isAnswer, isCommand, revision, type Command } from '../contract.js';
import { alias, example, order, replacement } from '../demo/fixture.js';

const spec = parseYaml(readFileSync(new URL('../../../api/credential-proxy-v1.yaml', import.meta.url), 'utf8'));

function plain(node: Node): unknown {
  if (node.kind === 'scalar') return node.value;
  if (node.kind === 'list') return node.items.map(plain);
  return Object.fromEntries([...node.fields].map(([k, v]) => [k, plain(v)]));
}
function at(...path: string[]) {
  let node = spec;
  for (const name of path) {
    assert.ok(node.kind === 'map', path.join('/'));
    const value: Node | undefined = node.fields.get(name);
    assert.ok(value, path.join('/'));
    node = value;
  }
  return plain(node);
}

test('the published proxy contract names every operation and status, and all local references resolve', () => {
  assert.equal(at('openapi'), '3.1.0');
  assert.deepEqual(at('security'), []);
  assert.equal(at('paths', '/v1/connections/{name}', 'get', 'operationId'), 'describe');
  assert.equal(at('paths', '/v1/operations', 'post', 'operationId'), 'execute');
  assert.equal(at('paths', '/v1/operations/reconcile', 'post', 'operationId'), 'reconcile');
  assert.equal(at('components', 'schemas', 'Name', 'pattern'), namePattern.source);
  assert.deepEqual(at('components', 'schemas', 'Failure', 'properties', 'outcome', 'enum'), [...failures]);
  for (const [, ref] of JSON.stringify(plain(spec)).matchAll(/"\$ref":"#\/([^"]+)"/g)) at(...ref.split('/'));
});

test('the public example reproduces the request and the receipt of the isolated fixture, offline', () => {
  const origin = 'http://127.0.0.1:14672';
  const task = order(origin);
  const info = describe(task.address);
  const command: Command = {
    action: 'replace',
    connection: alias,
    destination: info.destination,
    base: revision(task.previous),
    intent: digest([task.task, task.request]),
    document: replacement,
  };
  assert.deepEqual(
    at('paths', '/v1/connections/{name}', 'get', 'responses', '200', 'content', 'application/json', 'example'),
    info,
  );
  const input = at('paths', '/v1/operations', 'post', 'requestBody', 'content', 'application/json', 'example');
  assert.ok(isCommand(input));
  assert.deepEqual(input, command);
  const publisher = createPages(async () => assert.fail());
  const operation = digest(command);
  const { edition } = publisher.prepare(example(origin).target, replacement, task.previous, operation);
  const reply = at('components', 'responses', 'Answer', 'content', 'application/json', 'example');
  assert.ok(isAnswer(reply, command, task.previous, false, task.address));
  assert.deepEqual(reply, {
    operation,
    outcome: 'applied',
    version: '8',
    edition,
    body_hash: sha256(renderStorage(replacement, edition)),
    text_hash: digest(replacement),
  });
});
