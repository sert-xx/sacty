import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sha256 } from '@sacty/contracts/digest';
import type { Manifest, Source } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';

import { describe, index, validateManifest, validateSource } from '../../src/job.js';

const commit = 'a'.repeat(40);
const file = (content: string) => ({ data: Buffer.from(content).toString('base64') });
const files: Files = { 'src/example': file('one\ntwo\n') };
const remote: Source = { commit, github: 'example/repository', paths: ['src'], files: null };
const local: Source = { commit, files };

test('a source has either files or a repository', () => {
  validateSource(remote, true);
  validateSource(local, false);
  validateSource({ commit: 'b'.repeat(64), files: {} }, false);
  const rejected: [unknown, boolean][] = [
    [remote, false],
    [local, true],
    [null, true],
    [{ ...remote, files }, true],
    [{ commit, github: remote.github }, true],
    [{ ...remote, commit: 'main' }, true],
    [{ ...remote, commit: 'b'.repeat(64) }, true],
    [{ ...remote, paths: [] }, true],
    [{ ...remote, paths: ['../src'] }, true],
    [{ ...remote, token: 'synthetic' }, true],
    [{ ...local, github: 'example/repository' }, false],
    [{ ...local, commit: '--upload-pack=x' }, false],
    [{ ...local, files: { '.env': file('x') } }, false],
    [{ ...local, files: { a: { data: null } } }, false],
    [{ ...local, files: { a: {} } }, false],
  ];
  for (const [value, fetched] of rejected) {
    assert.throws(() => validateSource(value, fetched), Error, JSON.stringify(value));
  }
  for (const github of ['', 'repository', '-x/y', 'a/..', 'a/.', 'a/b/c', 'a/b\n', 'https://example/a']) {
    assert.throws(() => validateSource({ ...remote, github }, true), Error, github);
  }
});

test('a file is described by its content and its mode', () => {
  const lines: [string, number][] = [
    ['', 0],
    ['one', 1],
    ['one\n', 1],
    ['one\ntwo', 2],
    ['\n\n', 2],
  ];
  for (const [content, count] of lines) {
    const entry = describe(file(content));
    assert.equal(entry.lines, count, JSON.stringify(content));
    assert.equal(entry.bytes, content.length);
  }
  const plain = describe(file('one')).digest;
  // Spelled out, because the runtime and the controller must agree on this form.
  assert.equal(plain, sha256('{"data":"b25l","executable":false}'));
  assert.equal(describe({ ...file('one'), executable: false }).digest, plain);
  assert.notEqual(describe({ ...file('one'), executable: true }).digest, plain);
  assert.notEqual(describe(file('two')).digest, plain);
});

test('a manifest of a repository matches the requested paths', () => {
  const base = (): Manifest => index({ commit, files, excluded: 2, reserved_dirs: { config: true } });
  validateManifest(base(), remote);
  const entry = describe(file('one\ntwo\n'));
  const rejected: ((manifest: Manifest) => unknown)[] = [
    (m) => ({ ...m, commit: 'b'.repeat(40) }),
    (m) => ({ ...m, entries: {} }),
    (m) => ({ ...m, entries: null }),
    (m) => ({ ...m, entries: { ...m.entries, 'src2/out': entry } }),
    (m) => ({ ...m, entries: { ...m.entries, 'src/.env': entry } }),
    (m) => ({ ...m, entries: { ...m.entries, 'src/EXAMPLE': entry } }),
    (m) => ({ ...m, entries: { 'src/example': { ...entry, lines: 0 } } }),
    (m) => ({ ...m, entries: { 'src/example': { ...entry, lines: entry.bytes + 1 } } }),
    (m) => ({ ...m, entries: { 'src/example': { ...entry, bytes: -1 } } }),
    (m) => ({ ...m, entries: { 'src/example': { ...entry, digest: 'unknown' } } }),
    (m) => ({ ...m, entries: { 'src/example': { ...entry, content: 'one' } } }),
    (m) => ({ ...m, reserved_dirs: { '../outside': true } }),
    (m) => ({ ...m, reserved_dirs: { config: false } }),
    (m) => ({ ...m, excluded: -1 }),
    (m) => ({ ...m, files }),
  ];
  for (const [i, change] of rejected.entries()) {
    assert.throws(() => validateManifest(change(base()), remote), Error, `case ${i}`);
  }
  assert.throws(() => validateManifest(base(), { ...remote, paths: ['src', 'docs'] }), Error);
});

test('a manifest of local files equals the one of the files that were sent', () => {
  const base = index({ commit, files, excluded: 0 });
  assert.deepEqual(Object.keys(base).sort(), ['commit', 'entries']);
  validateManifest(base, local);
  validateManifest({ ...base, excluded: 0, reserved_dirs: {} }, local);
  for (const bad of [
    { ...base, excluded: 1 },
    { ...base, entries: { 'src/example': describe(file('one\nTWO\n')) } },
    { ...base, entries: { ...base.entries, 'src/added': describe(file('x')) } },
  ]) {
    assert.throws(() => validateManifest(bad, local), /一致しません/);
  }
});
