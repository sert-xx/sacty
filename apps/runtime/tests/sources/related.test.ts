import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Collection, LookupError, type Query } from '../../src/sources/query.js';
import { related } from '../../src/sources/related.js';

const collection = (files: Record<string, string>): Collection => new Map(Object.entries(files));

const query = (pattern: string, fields: Partial<Query> = {}): Query => ({
  operation: 'related',
  path: '',
  pattern,
  offset: 0,
  ...fields,
});

const shop = collection({
  'src/labels.go': 'package labels\nfunc OrderLabel() string {return "注文"}\n',
  'tests/Summary.spec.ts': 'const summary = orderLabel();\n',
  irrelevant: '注文\n'.repeat(301),
  'OrderLabel.json': '{}',
  '/guide/knowledge/note.md': '注文 orderLabel private-guide',
  '@guide:skills/labels/SKILL.md': '注文 orderLabel private-guide',
});

test('combined terms rank above repetition, and a matching name is enough', () => {
  const found = related(shop, query('注文 orderLABEL 注文'));
  assert.match(found, /^src\/labels\.go:2: func OrderLabel/);
  assert.match(found, /^tests\/Summary\.spec\.ts:1: const summary/m);
  assert.match(found, /^OrderLabel\.json \[path only\]$/m);
  assert.doesNotMatch(found, /guide/);
  // Neither the order nor the repetition of a term matters.
  assert.equal(related(shop, query('orderLabel　注文')), found);
});

test('terms are literal and can be limited to one file', () => {
  const path = 'tests/Summary.spec.ts';
  assert.equal(related(shop, query('orderLabel', { path })), `${path}:1: const summary = orderLabel();\n`);
  assert.equal(related(shop, query('orderLabel.*', { path })), '[no matches]');
});

test('a declaration ranks above a mention', () => {
  const files = collection({ 'a.ts': '// about total sums', 'b.ts': 'function total() {}' });
  assert.equal(related(files, query('total')), 'b.ts:1: function total() {}\na.ts:1: // about total sums\n');
});

test('each file shows its two most telling lines', () => {
  const files = collection({ 'a.ts': 'alpha\nalpha beta\nbeta\nalpha beta', 'b.ts': 'other' });
  assert.equal(related(files, query('alpha beta')), 'a.ts:2: alpha beta\na.ts:4: alpha beta\n');
});

test('an offset skips files', () => {
  const names = Array.from({ length: 14 }, (_, index) => `${String(index).padStart(2, '0')}.go`);
  const files = collection(Object.fromEntries(names.map((name) => [name, 'hit'])));
  assert.match(related(files, query('hit')), /07\.go:1: hit\n\[more: offset=8\]\n$/);
  const rest = related(files, query('hit', { offset: 8 }));
  assert.match(rest, /^08\.go:1: hit\n/);
  assert.match(rest, /13\.go:1: hit\n$/);
  assert.equal(related(files, query('hit'), 1), '00.go:1: hit\n[more: offset=1]\n');
  assert.equal(related(files, query('hit', { offset: Number.MAX_SAFE_INTEGER })), '[no matches]');
  assert.equal(related(collection({}), query('hit')), '[no matches]');
});

test('a long line is shortened around the term without breaking a character', () => {
  // The Kelvin sign and the dotted capital I change their size in lower case.
  for (const filler of ['\u212a', '\u0130', '😀']) {
    const files = collection({ long: `x${filler.repeat(4000)}［値］${filler.repeat(4000)}` });
    const found = related(files, query('［値］'));
    assert.ok(found.includes('［値］') && found.length < 400 && found.isWellFormed(), filler);
  }
});

test('the number of terms and an unknown path are checked', () => {
  const tooMany = Array.from({ length: 17 }, (_, index) => `t${index}`).join(' ');
  for (const bad of [query('   '), query(tooMany), query('hit', { path: '../missing' })]) {
    assert.throws(() => related(shop, bad), LookupError, JSON.stringify(bad));
  }
  // A guide is not an example of existing code.
  for (const path of ['/guide/knowledge/note.md', '@guide:skills/labels/SKILL.md']) {
    assert.throws(() => related(shop, query('注文', { path })), LookupError, path);
  }
});
