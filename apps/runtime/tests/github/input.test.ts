import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Publication } from '@sacty/contracts/backend';
import { maxPatch } from '@sacty/system/worktree/limits';

import { checkLogin, parseInput } from '../../src/github/input.js';

const publication: Publication = {
  id: 'a'.repeat(32),
  github: 'test/example',
  branch: 'main',
  base: 'b'.repeat(40),
  issue: 0,
  title: 'feat: 合成の変更',
  message: 'feat: 合成の変更',
  patch: 'diff',
  body: '',
};

const encode = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

test('an input carries the change and optionally the login', () => {
  assert.deepEqual(parseInput(encode(publication)), { publication, token: '' });
  const input = { ...publication, bootstrap: 'synthetic-token' };
  assert.deepEqual(parseInput(encode(input)), { publication, token: 'synthetic-token' });
  const revision = { ...publication, previous: { head: 'c'.repeat(40), number: 1 } };
  assert.deepEqual(parseInput(encode(revision)), { publication: revision, token: '' });
});

test('an unexpected input is rejected without repeating it', () => {
  const previous = { head: 'c'.repeat(40), number: 1 };
  const changes: Record<string, unknown>[] = [
    // Dropping any of these would ask for a new draft instead.
    { previous: null },
    { previous: {} },
    { previous: [previous] },
    { previous: { head: previous.head } },
    { previous: { ...previous, head: 'main' } },
    { previous: { ...previous, number: 0 } },
    { previous: { ...previous, number: 1.5 } },
    { previous: { ...previous, number: '1' } },
    { previous: { ...previous, force: true } },
    { id: 'A'.repeat(32) },
    { id: undefined },
    { github: 'example' },
    { github: 'test/../example' },
    { github: 'https://github.com/test/example' },
    { base: 'main' },
    { base: 'b'.repeat(64) },
    { branch: '' },
    { issue: -1 },
    { issue: 1.5 },
    { issue: '1' },
    { title: ' ' },
    { message: '' },
    { patch: '' },
    { patch: 'x'.repeat(maxPatch + 1) },
    { body: null },
    { bootstrap: '' },
    { bootstrap: null },
    { bootstrap: 'synthetic token' },
    { force: true },
  ];
  const input = { ...publication, bootstrap: 'synthetic-token' };
  const rejected = [
    ...changes.map((change) => encode({ ...input, ...change })),
    encode([input]),
    encode(null),
    Buffer.from(''),
    Buffer.from('synthetic-token'),
    Buffer.from([0xff]),
    Buffer.from(`{"id":"synthetic-token",${JSON.stringify(input).slice(1)}`), // Duplicate the top-level key.
  ];
  for (const data of rejected) {
    const label = data.toString().slice(0, 400);
    assert.throws(
      () => parseInput(data),
      (error: unknown) => error instanceof Error && !error.message.includes('synthetic'),
      label,
    );
  }
});

test('a login is accepted from the input or from a read-only mount in memory', () => {
  const root = '600 500 0:80 / / ro,relatime master:1 - overlay overlay rw';
  const other = '601 600 0:81 / /authentic ro,nosuid - tmpfs tmpfs rw';
  const prepared = '602 600 0:82 / /auth ro,nosuid master:2 - tmpfs tmpfs rw,size=1024k';
  const table = (...lines: string[]): string => `${[root, other, ...lines].join('\n')}\n`;

  assert.doesNotThrow(() => checkLogin(table(prepared), ''));
  assert.doesNotThrow(() => checkLogin(table(), 'synthetic-token'));

  assert.throws(() => checkLogin(table(), ''));
  assert.throws(() => checkLogin(table(prepared), 'synthetic-token'));
  assert.throws(() => checkLogin(table(prepared, prepared), ''));
  assert.throws(() => checkLogin(table(prepared.replace('/auth ro', '/auth rw')), ''));
  assert.throws(() => checkLogin(table(prepared.replace('- tmpfs', '- ext4')), ''));
});

test('an append is an exact working branch contract and cannot be downgraded to a draft', () => {
  const append = { ref: 'author/fix', comparison: 'd'.repeat(40) };
  const previous = { head: publication.base, number: 7, append };
  const input = { ...publication, github: 'code.example.org/test/example', previous };
  assert.deepEqual(parseInput(encode(input)).publication, input);
  for (const broken of [
    { ...previous, head: 'd'.repeat(40) },
    ...[
      { ...append, force: true },
      { ref: 'other' },
      null,
      { ...append, ref: publication.branch },
      { ...append, comparison: 'x' },
    ].map((value) => ({ ...previous, append: value })),
  ])
    assert.throws(() => parseInput(encode({ ...input, previous: broken })));
});
