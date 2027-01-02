import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/load.js';

const direct = 'email: sample@example.test, token: env:SERVICE_TOKEN';
const proxy = 'proxy: http://127.0.0.1:8099';
const site = 'url: https://sample.atlassian.net, projects: [stock]';
const mapping = (auth: string) => `version: 1
jira:
  tickets: {edition: cloud, ${site}, ${auth}}
confluence:
  wiki: {${site}, ${auth}, link_write: true}
`;

test('the same browser destinations work with controller credentials or loopback injection', () => {
  const a = parseConfig(mapping(direct), '/');
  const b = parseConfig(mapping(proxy), '/');
  for (const cfg of [a, b]) {
    assert.equal(cfg.jira?.tickets.url, cfg.confluence?.wiki.url);
    assert.equal(cfg.jira?.tickets.link_write, undefined);
    assert.equal(cfg.confluence?.wiki.link_write, true);
  }
  assert.equal(b.jira?.tickets.token, undefined);
  assert.equal(b.confluence?.wiki.proxy, 'http://127.0.0.1:8099');
});

test('reject ambiguous bindings, unsafe proxy settings and accidental credential disclosure', () => {
  for (const auth of [
    direct + ', ' + proxy,
    'proxy: http://198.51.100.1:8800',
    'proxy: http://127.0.0.1:8080/path',
    'token: plain-value, email: sample@example.test',
    'proxy: http://127.0.0.1:99999',
  ]) {
    for (const source of [
      mapping(direct).replace(direct, auth),
      mapping(direct).replace(direct + ', link_write', auth + ', link_write'),
    ])
      assert.throws(() => parseConfig(source, '/'));
  }
  assert.throws(() => parseConfig(mapping(proxy).replace('wiki:', 'tickets:'), '/'));
  assert.throws(() => parseConfig(mapping(direct).replace('true', '"yes"'), '/'));
});
