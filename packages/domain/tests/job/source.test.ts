import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest, sha256 } from '@sacty/contracts/digest';
import type { Manifest, Source } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';

import { describe, describeFiles, index, packDigest, validateManifest, validateSource } from '../../src/job.js';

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

const pack: Files = {
  'skills/audit/SKILL.md': file('手順\n'),
  'skills/audit/scripts/run.mjs': { ...file('run\n'), executable: true },
  'skills/audit/empty.csv': file(''),
  'skills/style/SKILL.md': file('書き方\n'),
};

test('a pack holds complete skills and nothing of the project', () => {
  validateSource({ ...local, pack }, false);
  validateSource({ ...remote, pack }, true);
  const { 'skills/audit/SKILL.md': guide, ...headless } = pack;
  assert.ok(guide);
  for (const bad of [
    {},
    null,
    files,
    headless,
    { ...pack, 'src/example': file('x') },
    { ...pack, 'skills/README.md': file('x') },
    { ...pack, 'skills/_private/SKILL.md': file('x') },
    { ...pack, 'skills/audit/../../outside': file('x') },
    { ...pack, 'skills/audit/.env': file('x') },
    { ...pack, 'skills/audit/skill.md': file('x') },
    { ...pack, 'skills/audit/data': { data: null } },
  ]) {
    assert.throws(() => validateSource({ ...local, pack: bad }, false), Error, JSON.stringify(bad));
    assert.throws(() => validateSource({ ...remote, pack: bad }, true), Error, JSON.stringify(bad));
  }
});

test('a pack that was lost, changed or mixed with the base is noticed', () => {
  const snapshot = { commit, files, excluded: 0 };
  const plain = index(snapshot);
  const other = (changes: Files): Manifest => index(snapshot, { ...pack, ...changes });
  const { 'skills/audit/empty.csv': dropped, ...rest } = pack;
  assert.ok(dropped);
  const script = 'skills/audit/scripts/run.mjs';
  for (const source of [local, remote]) {
    const sent: Source = { ...source, pack };
    validateManifest(index(snapshot, pack), sent);
    validateManifest(plain, source);
    for (const bad of [
      plain,
      { ...plain, pack: {} },
      { ...plain, pack: null },
      { ...plain, entries: { ...plain.entries, ...describeFiles(pack) } },
      index(snapshot, rest),
      other({ [script]: file('run\n') }),
      other({ [script]: { ...file('ran\n'), executable: true } }),
      other({ 'skills/audit/added.md': file('x') }),
    ]) {
      assert.throws(() => validateManifest(bad, sent), Error, JSON.stringify(bad));
    }
    // A pack that nobody has sent is no better than a missing one.
    assert.throws(() => validateManifest(index(snapshot, pack), source), Error);
  }
});

test('the controller and the runtime name a pack alike, and the base stays as it was', () => {
  const snapshot = { commit, files, excluded: 0 };
  const manifest = index(snapshot, pack);
  assert.equal(packDigest(manifest.pack), digest(describeFiles(pack)));
  assert.equal(packDigest(undefined), undefined);
  assert.deepEqual(manifest.entries, index(snapshot).entries);
  // Tasks that are already running keep the digest of their manifest.
  assert.equal(digest(index(snapshot)), digest({ commit, entries: describeFiles(files) }));
  assert.notEqual(digest(manifest), digest(index(snapshot)));
});
