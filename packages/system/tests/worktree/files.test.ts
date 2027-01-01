import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Files } from '@sacty/contracts/worktree';
import { checkDelta } from '@sacty/domain/job/files';
import * as rules from '@sacty/domain/worktree';

import {
  apply,
  checkFiles,
  compare,
  createFile,
  deltaPaths,
  inScope,
  LimitError,
  limitMessage,
  maxFile,
  maxFiles,
  maxTotal,
} from '../../src/worktree.js';
import { text } from './support.js';

test('changes follow the shared rules and not a copy of them', () => {
  const actual = { apply, compare, createFile, deltaPaths, inScope };
  for (const [name, rule] of Object.entries(actual)) {
    assert.equal(rule, rules[name as keyof typeof actual], name);
  }
});

test('file sets that a disk cannot hold are rejected', () => {
  const sets: Files[] = [
    { a: text(''), 'a/x': text('') },
    { a: text(''), A: text('') },
    { '\u00e9': text(''), 'e\u0301': text('') },
    { 'dir/A/x': text(''), 'dir/a': text('') },
  ];
  for (const files of sets) assert.throws(() => checkFiles(files), Object.keys(files).join());
});

test('content must be canonical base64', () => {
  for (const data of ['QQ', 'QR==', 'Q Q=', 'QUI=\n', '_-8=']) {
    assert.throws(() => checkFiles({ a: { data } }), JSON.stringify(data));
  }
  checkFiles({ a: { data: '' }, b: { data: 'QQ==' } });
});

test('limits are reported without details of the source', () => {
  const block = createFile(Buffer.alloc(maxFile));
  const full: Files = Object.fromEntries(
    Array.from({ length: maxTotal / maxFile }, (_, i) => [`f${i}`, block]),
  );
  checkFiles(full);
  const many: Files = Object.fromEntries(Array.from({ length: maxFiles + 1 }, (_, i) => [`f${i}`, text('')]));
  const cases: [() => void, string][] = [
    [() => apply(full, { overflow: text('x') }), '32 MiB'],
    [() => checkFiles({ large: createFile(Buffer.alloc(maxFile + 1)) }), '4 MiB'],
    [() => checkFiles(many), '20000'],
  ];
  for (const [action, expected] of cases) {
    assert.throws(action, (error: unknown) => {
      const message = limitMessage(new Error('private name', { cause: error }));
      return message.includes(expected) && !message.includes('private');
    });
  }
  assert.equal(limitMessage(new Error(new LimitError('file').message)), '');
  assert.equal(limitMessage(undefined), '');
});

test('a limit found by the rules of a job has the same diagnostic', () => {
  const large = createFile(Buffer.alloc(maxFile + 1));
  assert.throws(
    () => checkDelta({ large }),
    (error: unknown) => error instanceof LimitError && limitMessage(error).includes('4 MiB'),
  );
});
