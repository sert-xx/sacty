import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { File, Files } from '@sacty/contracts/worktree';

import {
  apply,
  compare,
  createFile,
  deltaPaths,
  fileData,
  inScope,
  inSources,
  sameFile,
  touchesReserved,
} from '../src/worktree.js';

const text = (content: string, executable = false): File => createFile(Buffer.from(content), executable);

test('a file holds only the bytes of its view', () => {
  const view = new Uint8Array(Buffer.from('before-content-after')).subarray(7, 14);
  assert.equal(fileData(createFile(view)).toString(), 'content');
  assert.ok(sameFile(text('x'), { data: text('x').data, executable: false }));
  assert.equal(sameFile(text('x'), text('x', true)), false);
});

test('a delta holds only what changed and restores the result', () => {
  const before: Files = {
    same: text('same'),
    content: text('old'),
    mode: text('tool'),
    removed: text('gone'),
  };
  const after: Files = {
    same: { data: text('same').data, executable: false },
    content: text('new'),
    mode: text('tool', true),
    added: text(''),
  };
  const delta = compare(before, after);
  assert.deepEqual(deltaPaths(delta), ['added', 'content', 'mode', 'removed']);
  assert.equal(delta['removed'], null);
  assert.deepEqual(compare(apply(before, delta), after), {});
  assert.deepEqual(compare(after, after), {});
});

test('a rejected change leaves the base untouched', () => {
  const base: Files = { a: text('one'), b: text('two') };
  const original = structuredClone(base);
  assert.throws(() => apply(base, { a: null, missing: null }), /削除対象/);
  assert.throws(() => apply(base, { a: null, '../escape': text('x') }), /変更できない/);
  assert.throws(() => apply(base, { 'a/child': text('x') }), /衝突/);
  assert.deepEqual(base, original);
});

test('names of object members are ordinary files', () => {
  const files: Files = Object.fromEntries([['__proto__', text('x')]]);
  const delta = compare({}, files);
  assert.deepEqual(deltaPaths(delta), ['__proto__']);
  assert.deepEqual(Object.keys(apply({}, delta)), ['__proto__']);
  assert.throws(() => apply({}, { constructor: null }), /削除対象/);
});

test('editing is narrower than reading', () => {
  assert.equal(inScope('doc/a', ['doc']), true);
  assert.equal(inScope('docs/a', ['doc']), false);
  assert.equal(inScope('doc/.env', ['doc']), false);
  for (const name of ['.github/workflows/ci.yml', '.GitHub/actions/a/action.yml', '.gitmodules']) {
    assert.equal(inScope(name), false, name);
  }
  assert.equal(inSources('.github/workflows/ci.yml'), true);
});

test('a change cannot take the place of a directory with protected files', () => {
  const reserved = { config: true, app: true, 'app/\u304b\u3099': true } as const;
  for (const name of ['config', 'Config', 'app', 'app/\u304c']) {
    assert.equal(touchesReserved({ other: text('x'), [name]: text('x') }, reserved), true, name);
    // The snapshot does not show the collision.
    assert.doesNotThrow(() => apply({}, { [name]: text('x') }), name);
  }
  for (const name of ['config/app.json', 'configs', 'app/other', 'constructor']) {
    assert.equal(touchesReserved({ [name]: text('x') }, reserved), false, name);
  }
  assert.equal(touchesReserved({ config: text('x') }), false);
});
