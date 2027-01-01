import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/load.js';
const definition = `version: 1
defaults: {backend: agent}
backends:
  agent: {kind: docker, image: "sample:1"}
operations:
  inventory:
    project: shop
    backend: agent
    label: "A"
    effect: "公開"
    adapter: json-field
    route: standard
    resource: https://example.invalid/rows/1
    field: status
    values: [open, closed]
    secret: 'op://test/row/key'
`;
test('only an explicit route and a fixed resource and field are allowed', () => {
  const validate = (s: string) => parseConfig(s, '').operations!.inventory;
  const field = validate(definition);
  assert.equal(field?.secret, 'op://test/row/key');
  const direct = definition.replace('standard', 'disabled').replace(/ {4}secret:.+/, '');
  assert.equal(validate(direct)?.route, 'disabled');
  const custom = direct.replace('disabled', 'external\n    proxy_image: sample:2');
  assert.equal(validate(custom)?.proxy_image, 'sample:2');
  for (const bad of [
    definition.replace('    route: standard', ''),
    definition.replace('standard', 'disabled'),
    definition.replace('standard', 'external'),
    definition.replace('https:', 'http:'),
    definition.replace('/rows/1', '/a?q=1'),
    definition.replace('/rows/1', '/../items'),
    definition.replace('example.invalid', 'user@example.invalid'),
    definition.replace('status', '__proto__'),
    definition.replace('open, closed', 'open, open'),
    definition.replace('adapter: json-field', 'adapter: confluence'),
    definition.replace('    secret:', '    arbitrary:'),
    custom.replace('sample:2', '-command'),
    direct + '    proxy_image: sample:1\n',
  ])
    assert.throws(() => validate(bad));
});
