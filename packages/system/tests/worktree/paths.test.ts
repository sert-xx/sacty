import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  apply,
  checkFiles,
  excluded,
  inScope,
  inSources,
  safePath,
  validateSourcePaths,
} from '../../src/worktree.js';
import { text } from './support.js';

test('unsafe and protected names are rejected', () => {
  const names = [
    '',
    '.',
    '..',
    '/tmp/file',
    'a/',
    'a/../b',
    'a//b',
    'C:\\x',
    'trailing.',
    'trailing ',
    'tab\tfile',
    'a\u202eb',
    'a\u2028b',
    'a\ud800b',
    'x'.repeat(241),
    'x/'.repeat(400) + 'x',
    'x/.Git/config',
    'x/.git./info',
    'a/.ENV.local',
    'config/production.env',
    'a/id_rsa',
    'a/auth.json',
    '.ssh/config',
    'server.KEY',
    '.pem',
    'cert.p12',
    '.codex/hooks.json',
    '.mcp.json',
    'x/.sacty-v2/state.db',
  ];
  for (const name of names) assert.equal(safePath(name), false, JSON.stringify(name));
  for (const name of ['src/日本語 a.md', 'apps/web/[id].js', 'environment.ts', '__proto__']) {
    assert.equal(safePath(name), true, name);
  }
});

test('editing is narrower than reading', () => {
  assert.equal(inScope('doc/a', ['doc']), true);
  assert.equal(inScope('docs/a', ['doc']), false);
  for (const name of ['.github/workflows/ci.yml', '.GitHub/actions/a/action.yml', '.gitmodules']) {
    assert.equal(inScope(name), false, name);
  }
  assert.equal(inSources('.github/workflows/ci.yml'), true);
  assert.equal(inSources('../doc', ['doc']), false);
});

test('the settings folders are never source but stay readable for their operator', () => {
  for (const name of [
    '.sacty',
    '.sacty/config.yaml',
    'app/.Sacty/session',
    '.kouba',
    '.kouba/instructions/common.md',
    'app/.Kouba/rules.md',
  ]) {
    assert.equal(inSources(name), false, name);
    assert.equal(inScope(name), false, name);
    assert.throws(() => validateSourcePaths([name]));
    assert.throws(() => apply({}, { [name]: text('x') }));
    assert.throws(() => checkFiles({ [name]: text('x') }));
  }
  for (const name of ['.sacty-notes/a.md', 'docs/.sacty.md', 'sacty/config.yaml']) {
    assert.equal(inSources(name), true, name);
  }
  assert.equal(excluded('/home/user/.sacty/config.yaml'), false);
  assert.equal(excluded('/home/user/.kouba/rules.md'), false);
  // A context names the folder of its rules by a safe path.
  assert.equal(safePath('.kouba'), true);
});

test('source paths are a short list of distinct safe paths', () => {
  validateSourcePaths(undefined);
  validateSourcePaths(['apps/web', 'test']);
  const many = Array.from({ length: 65 }, (_, i) => `dir${i}`);
  for (const paths of [[], ['a', 'a'], ['../a'], ['.env'], ['a\u202e'], many]) {
    assert.throws(() => validateSourcePaths(paths), /source_paths/);
  }
});
