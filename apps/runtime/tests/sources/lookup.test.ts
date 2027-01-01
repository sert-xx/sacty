import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lookup } from '../../src/sources/lookup.js';
import { compilePattern, limitTime } from '../../src/sources/pattern.js';
import { type Collection, LookupError, type Query } from '../../src/sources/query.js';

const collection = (files: Record<string, string>): Collection => new Map(Object.entries(files));

const query = (operation: string, fields: Partial<Query> = {}): Query => ({
  operation,
  path: '',
  pattern: '',
  offset: 0,
  ...fields,
});

const small = collection({ 'b.txt': '二番目', 'a.txt': 'first\r\nsecond', 'many.txt': '行\n'.repeat(125) });

test('list, search and read return numbered lines in a stable order', () => {
  assert.equal(lookup(small, query('list', { pattern: '^[ab]' }), 'sources'), 'a.txt\nb.txt\n');
  assert.equal(
    lookup(small, query('search', { pattern: '二番|sec' }), 'sources'),
    'a.txt:2: second\nb.txt:1: 二番目\n',
  );
  // A carriage return belongs to the line break.
  assert.equal(lookup(small, query('search', { pattern: 'first$' }), 'sources'), 'a.txt:1: first\n');
  assert.equal(lookup(small, query('search', { path: 'b.txt', pattern: 'sec' }), 'sources'), '[no matches]');
  assert.match(
    lookup(small, query('read', { path: 'many.txt' }), 'sources'),
    /:100: 行\n\[more: offset=100\]\n$/,
  );
  assert.match(
    lookup(small, query('read', { path: 'many.txt', offset: 100 }), 'sources'),
    /^many\.txt:101: 行\n/,
  );
});

test('invalid queries and names outside of the collection are rejected', () => {
  const bad = [
    query('write'),
    query('related', { pattern: 'first' }),
    query('read'),
    query('read', { path: '../private' }),
    query('read', { path: '/etc/hosts' }),
    query('list', { pattern: '[' }),
    query('search', { offset: -1 }),
    query('search', { pattern: 'あ'.repeat(171) }),
    query('search', { limit: 5 }),
  ];
  for (const item of bad) {
    assert.throws(() => lookup(small, item, 'sources'), LookupError, JSON.stringify(item));
  }
});

test('discovery returns short pages and accepts a limit', () => {
  const files = collection({ one: 'hit\n'.repeat(105) });
  for (const operation of ['read', 'search']) {
    const page = (fields: Partial<Query>) =>
      lookup(files, query(operation, { path: 'one', ...fields }), 'discovery');
    assert.match(page({}), /one:30: hit\n\[more: offset=30\]\n$/);
    assert.equal(
      page({ offset: 100, limit: 3 }),
      'one:101: hit\none:102: hit\none:103: hit\n[more: offset=103]\n',
    );
    assert.match(page({ limit: Number.MAX_SAFE_INTEGER }), /\[more: offset=100\]\n$/);
    assert.throws(() => page({ limit: 0 }), LookupError);
  }
});

test('a long line is split without losing or breaking a character', () => {
  const line = `a${'😀'.repeat(9000)}末尾`;
  const files = collection({ long: line });
  let restored = '';
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const page = lookup(files, query('read', { path: 'long', offset }), 'sources');
    assert.ok(page.isWellFormed());
    assert.ok(Buffer.byteLength(page) < 24 * 1024);
    const more: RegExpExecArray | null = /\[more: offset=(\d+)\]\n$/.exec(page);
    restored += page.slice(0, more?.index).replaceAll('long:1: ', '').replaceAll('\n', '');
    offset = more === null ? undefined : Number(more[1]);
  }
  assert.equal(restored, line);

  const found = lookup(files, query('search', { pattern: '末尾' }), 'sources');
  assert.ok(found.isWellFormed() && found.endsWith('末尾\n') && found.length < 2000);
});

test('candidates offers nothing but related', () => {
  for (const operation of ['list', 'search', 'read']) {
    assert.throws(() => lookup(small, query(operation, { path: 'a.txt' }), 'candidates'), /only related/);
  }
  assert.match(
    lookup(small, query('related', { pattern: 'second' }), 'candidates'),
    /^\[Stage-start snapshot only\..*\]\na\.txt:2: second\n$/,
  );
});

test('patterns common in code searches work, and unsupported escapes fail', () => {
  assert.ok(compilePattern('(?i)ORDER').test('order'));
  assert.ok(compilePattern('interface {').test('type A interface {'));
  assert.ok(compilePattern(String.raw`foo\-bar\_`).test('foo-bar_'));
  assert.ok(compilePattern(String.raw`^\p{Script=Han}+$`).test('注文'));
  for (const pattern of [String.raw`\p{Han}`, String.raw`\Afoo`, '[', '(?i)(', 'a(?i)b']) {
    assert.throws(() => compilePattern(pattern), LookupError, pattern);
  }
});

test('a slow search is interrupted without affecting the next one', () => {
  const slow = () => {
    // Bound the work even if the timeout regresses.
    const end = performance.now() + 500;
    const pattern = compilePattern('^source');
    while (performance.now() < end) pattern.test('source file');
    return 'finished';
  };
  assert.throws(() => limitTime(slow, 50), /too long/);
  assert.equal(
    limitTime(() => 'ok'),
    'ok',
  );
  assert.throws(
    () =>
      limitTime(() => {
        throw new LookupError('invalid query');
      }),
    LookupError,
  );
});
