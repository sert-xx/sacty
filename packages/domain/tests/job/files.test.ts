import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Files } from '@sacty/contracts/worktree';

import {
  checkDelta,
  checkFiles,
  excluded,
  excludedSource,
  inSources,
  LimitError,
  type LimitKind,
  limitMessage,
  maxChanges,
  maxFile,
  maxFiles,
  safePath,
  safeSource,
  validateSourcePaths,
} from '../../src/job/files.js';

const file = (content: string) => ({ data: Buffer.from(content).toString('base64') });

test('paths stay inside the root and name no protected file', () => {
  for (const good of ['a', 'src/main.ts', '日本語/資料.md', '.github/ci.yml', '__proto__', 'environment.ts']) {
    assert.ok(safePath(good), good);
  }
  for (const bad of [
    '',
    '.',
    '..',
    '/etc/passwd',
    'a/../b',
    'a//b',
    'a/',
    'a\\b',
    'C:a',
    'a\nb',
    'a\u202eb',
    'a\u2028b',
    'a\ud800',
    'a.',
    'a ',
    'a'.repeat(241),
    'a/'.repeat(400) + 'a',
    '.git/config',
    'x/.GIT/config',
    '.env',
    'x/.env.local',
    'production.env',
    'x/server.PEM',
    'x/id_rsa',
    'auth.json',
  ]) {
    assert.equal(safePath(bad), false, JSON.stringify(bad));
  }
  assert.ok(safePath('.sacty/config.yaml'));
  assert.equal(safeSource('.sacty/config.yaml'), false);
});

test('the settings folders are never source, and a change to one is an error', () => {
  for (const name of ['.sacty/session', '.kouba/instructions/common.md', 'app/.Kouba/rules.md']) {
    assert.equal(safeSource(name), false, name);
    assert.equal(inSources(name), false, name);
    assert.throws(() => validateSourcePaths([name]), /source_paths/, name);
    assert.throws(() => checkFiles({ [name]: file('x') }), /ファイルパス/, name);
    assert.throws(() => checkDelta({ [name]: file('x') }), /変更できない/, name);
    assert.throws(() => checkDelta({ [name]: null }), /変更できない/, name);
  }
  // The operator names these folders in the settings, unlike the state of the product.
  for (const name of ['.sacty', '.kouba']) assert.ok(safePath(name) && !excluded(`/srv/${name}`), name);
  assert.ok(!safePath('.sacty-v2') && excluded('/srv/.sacty-v2/state.db'));
  // A disk that ignores trailing dots would open the folder itself.
  assert.ok(excludedSource('app/.Kouba. /rules.md'));
  for (const name of ['.kouba-notes/a.md', 'docs/.kouba.md', 'kouba/rules.md']) {
    assert.ok(safeSource(name), name);
  }
});

test('selected sources include their descendants only', () => {
  assert.ok(inSources('src/a.ts', ['src']));
  assert.ok(inSources('src', ['src']));
  assert.ok(inSources('anything'));
  assert.equal(inSources('src2/a.ts', ['src']), false);
  assert.equal(inSources('src/../secret', ['src']), false);
  assert.equal(inSources('.env'), false);
});

test('source paths are distinct, safe and never an empty list', () => {
  validateSourcePaths(undefined);
  validateSourcePaths(['src', 'docs/guide']);
  for (const bad of [[], ['a', 'a'], ['../a'], ['.env'], Array.from({ length: 65 }, (_, i) => `d${i}`)]) {
    assert.throws(() => validateSourcePaths(bad), /source_paths/);
  }
});

test('file names must not collide on a folding disk', () => {
  checkFiles({ 'a/b': file('x'), 'a/c': file('') });
  assert.throws(() => checkFiles({ README: file('x'), readme: file('y') }), /名前があります/);
  assert.throws(() => checkFiles({ '\u304c': file('x'), '\u304b\u3099': file('y') }), /名前があります/);
  assert.throws(() => checkFiles({ A: file('x'), 'a/b': file('y') }), /衝突/);
  assert.throws(() => checkFiles({ '.env': file('x') }), /ファイルパス/);
});

test('content is canonical Base64 within the limits', () => {
  for (const data of ['YQ', 'YR==', 'YQ==\n', '*', 'Y Q=']) {
    assert.throws(() => checkFiles({ a: { data } }), /形式が不正/, JSON.stringify(data));
  }
  const large = { data: Buffer.alloc(maxFile).toString('base64') };
  checkFiles({ a: large });
  assert.throws(() => checkFiles({ a: { data: Buffer.alloc(maxFile + 1).toString('base64') } }), /4 MiB/);
  const names = Array.from({ length: 9 }, (_, i) => [`f${i}`, large] as const);
  assert.throws(() => checkFiles(Object.fromEntries(names)), /32 MiB/);
});

test('content that is missing is not an empty file', () => {
  checkFiles({ a: { data: '' } });
  const missing: Files = JSON.parse('{"a":{}}');
  assert.throws(() => checkFiles(missing), /指定されていません/);
});

test('each limit has its own cause', () => {
  const large = { data: Buffer.alloc(maxFile).toString('base64') };
  const total = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, large] as const));
  const deletions = Array.from({ length: maxChanges + 1 }, (_, i) => [`f${i}`, null] as const);
  const cases: [LimitKind, () => void][] = [
    ['file', () => checkFiles({ a: { data: Buffer.alloc(maxFile + 1).toString('base64') } })],
    ['file', () => checkDelta({ a: { data: Buffer.alloc(maxFile + 3).toString('base64') } })],
    ['total', () => checkDelta(total)],
    ['count', () => checkDelta(Object.fromEntries(deletions))],
  ];
  for (const [kind, action] of cases) {
    assert.throws(action, (error: unknown) => {
      assert.ok(error instanceof LimitError);
      assert.equal(error.kind, kind);
      assert.equal(limitMessage(new Error('private', { cause: error })), error.message);
      return true;
    });
  }
});

test('the number of files is limited', () => {
  const names = Array.from({ length: maxFiles + 1 }, (_, i) => [`f${i}`, file('')] as const);
  assert.throws(() => checkFiles(Object.fromEntries(names)), /ファイル数の上限/);
});

test('a delta can rename by case but cannot touch protected paths', () => {
  checkDelta({ README: null, readme: file('x') });
  assert.throws(() => checkDelta({ '.git/hooks/pre-commit': file('x') }), /変更できない/);
  assert.throws(() => checkDelta({ '../a': null }), /変更できない/);
  const deletions = Array.from({ length: maxChanges + 1 }, (_, i) => [`f${i}`, null] as const);
  assert.throws(() => checkDelta(Object.fromEntries(deletions)), /ファイル数の上限/);
});
