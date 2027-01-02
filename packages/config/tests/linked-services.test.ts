import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/load.js';

const url = 'https://sample.atlassian.net/wiki';
const mapping = (auth: string) => `version: 1
services:
  wiki: {url: ${url}/, projects: [stock], ${auth}}
`;

test('each runtime connection has an explicit route with the same public base URL', () => {
  for (const auth of [
    'route: standard, email: demo@example.test, token: env:TOKEN',
    'route: standard, token: op://team/agent/token',
    'route: external, proxy: http://127.0.0.1:8099/v1/wiki',
    'route: disabled',
    'route: disabled, token: env:TOKEN',
  ]) {
    const site = parseConfig(mapping(auth), '/').services?.wiki;
    assert.equal(site?.url, url);
    assert.deepEqual(site.projects, ['stock']);
  }
});
test('reject ambiguous routes, unsafe upstreams and credentials on custom proxies', () => {
  for (const auth of [
    'token: env:TOKEN',
    'route: standard',
    'route: standard, token: plain',
    'route: disabled, email: a@b.c',
    'route: external',
    'route: external, proxy: http://198.51.100.1:8080',
    'route: external, proxy: http://127.0.0.1:99999',
    'route: external, proxy: http://127.0.0.1:8123, token: env:TOKEN',
    'route: disabled, proxy: http://127.0.0.1:8123',
    'route: auto',
  ])
    assert.throws(() => parseConfig(mapping(auth), '/'), auth);
  for (const invalid of [
    'https://user@example.test',
    'http://remote.test',
    'https://example.test?key=x',
    'https://example.test#id',
  ])
    assert.throws(() => parseConfig(mapping('route: disabled').replace(url, invalid), '/'), invalid);
});
