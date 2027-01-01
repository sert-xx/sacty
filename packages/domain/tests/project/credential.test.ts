import assert from 'node:assert/strict';
import { test } from 'node:test';

import { holdsCredential } from '../../src/project/credential.js';

// Put together here, so that no scanner takes this file for a leak.
const token = `ghp_${'x'.repeat(36)}`;

test('the usual forms of a credential are found', () => {
  for (const text of [
    'repository: https://synthetic@github.com/example/shop',
    'repository: https://user:synthetic@git.example.org/shop',
    'repository: ssh://git:synthetic@git.example.org/shop',
    '# https://synthetic@github.com/example/shop',
    `name: ${token}`,
    `name: AKIA${'A'.repeat(16)}`,
    `-----BEGIN OPENSSH ${'PRIVATE KEY'}-----`,
    'version: 1\napi_key: synthetic\n',
    'context:\n  access-token: "synthetic"\n',
    '- password: synthetic',
    '{ secret: synthetic }',
  ]) {
    assert.equal(holdsCredential(text), true, text);
  }
});

test('an ordinary definition is not hidden', () => {
  for (const text of [
    '',
    'context:\n  repo: git@github.com:example/rules.git\n  path: contexts/token\n',
    'repository: ssh://git@git.example.org:2222/team/shop',
    'repository: https://git.example.org:8443/team/shop',
    'name: トークンの管理\nbase_environment: sacty-base\n',
    '# see https://example.org/@team/shop',
    // Names of targets that only open a section.
    'repositories:\n  api-token:\n    repository: https://github.com/example/api-token\n',
    'repositories:\n  secrets: {repository: https://github.com/example/secrets}\n',
    'checks: [[npm, run, "test:token"]]',
    'allowed_paths: [src/disk-management-service-layer]',
  ]) {
    assert.equal(holdsCredential(text), false, text);
  }
});

test('a long text without a match is checked quickly', () => {
  const size = 48 * 1024;
  const started = performance.now();
  for (const part of ['a', ' ', '-', '- ', '://', 'https://', 'token', '\n', '{ ']) {
    assert.equal(holdsCredential(part.repeat(size / part.length)), false, part);
  }
  assert.ok(performance.now() - started < 2000);
});
