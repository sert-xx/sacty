import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Entry, Manifest, Source } from '@sacty/contracts/job';
import type { Snapshot } from '@sacty/contracts/worktree';

import { createManifest, describeFile, validateManifest, validSource } from '../../src/worktree.js';
import { text } from './support.js';

const commit = 'a'.repeat(40);
const remote: Source = {
  commit,
  github: 'example/repository',
  paths: ['src'],
  files: null,
};
const snapshot: Snapshot = {
  commit,
  files: { 'src/demo': text('one\ntwo\n') },
  excluded: 1,
  reserved_dirs: { config: true },
};

test('a file is described without its content', () => {
  const cases: [string, number, number][] = [
    ['', 0, 0],
    ['\n', 1, 1],
    ['one\ntwo', 2, 7],
    ['one\ntwo\n', 2, 8],
  ];
  for (const [content, lines, bytes] of cases) {
    const entry = describeFile(text(content));
    assert.deepEqual([entry.lines, entry.bytes], [lines, bytes], JSON.stringify(content));
  }
  const { data } = text('x');
  const plain = describeFile({ data }).digest;
  assert.equal(describeFile({ data, executable: false }).digest, plain);
  assert.notEqual(describeFile({ data, executable: true }).digest, plain);
});

test('a remote manifest must match the requested source', () => {
  const good = createManifest(snapshot);
  validateManifest(good, remote);
  const entry = describeFile(text('one\ntwo\n'));
  const entries = (value: Entry, name = 'src/demo'): Partial<Manifest> => ({
    entries: { [name]: value },
  });
  const changes: Partial<Manifest>[] = [
    { commit: 'b'.repeat(40) },
    { entries: {} },
    { entries: { 'src/demo': entry, 'src2/out': entry } },
    { entries: { 'src/demo': entry, 'src/.env': entry } },
    entries({ ...entry, lines: 0 }),
    entries({ ...entry, lines: entry.bytes + 1 }),
    entries({ ...entry, bytes: -1 }),
    entries({ ...entry, digest: 'unknown' }),
    { reserved_dirs: { '../outside': true } },
    { excluded: -1 },
  ];
  for (const change of changes) {
    assert.throws(() => validateManifest({ ...good, ...change }, remote), JSON.stringify(change));
  }
});

test('a local manifest must describe exactly the supplied files', () => {
  const source: Source = { commit, files: snapshot.files };
  const good = createManifest({ commit, files: snapshot.files, excluded: 0 });
  validateManifest(good, source);
  const other = { 'src/demo': describeFile(text('two\none\n')) };
  assert.throws(() => validateManifest({ ...good, entries: other }, source));
  assert.throws(() => validateManifest({ ...good, excluded: 1 }, source));
});

test('a source is either remote or carries its files', () => {
  assert.equal(validSource(remote, true), true);
  assert.equal(validSource(remote, false), false);
  const local: Source = { commit, files: snapshot.files };
  assert.equal(validSource(local, false), true);
  assert.equal(validSource(local, true), false);
  assert.equal(validSource({ ...remote, github: 'example/../other' }, true), false);
  assert.equal(validSource({ ...remote, commit: 'main' }, true), false);
  assert.equal(validSource({ commit, files: { '.env': text('x') } }, false), false);
});
