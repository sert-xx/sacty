import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest, newId, sha256 } from '../src/digest.js';

test('sha256 matches the published vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sha256 reads text as UTF-8 and only the visible part of a byte view', () => {
  assert.equal(sha256('日本語'), sha256(new TextEncoder().encode('日本語')));
  const bytes = new TextEncoder().encode('xabcx');
  assert.equal(sha256(bytes.subarray(1, 4)), sha256('abc'));
});

test('sha256 rejects text that UTF-8 cannot represent', () => {
  assert.throws(() => sha256('\ud800'), /不正な文字/);
  assert.throws(() => sha256('a\udc00'), /不正な文字/);
});

// The expected text is spelled out. Encoding it again here would hide a change
// of order, escaping or spacing from the test.
test('digest identifies the canonical text', () => {
  const cases: [unknown, string][] = [
    [null, 'null'],
    [['d4', 2, null], '["d4",2,null]'],
    [{ b: 'a < b', a: 1 }, '{"a":1,"b":"a < b"}'],
    [{ z: '日本語', a: undefined }, '{"z":"日本語"}'],
  ];
  for (const [value, text] of cases) assert.equal(digest(value), sha256(text), text);
});

test('digest ignores field order and separates different data', () => {
  assert.equal(digest({ a: 1, b: { c: 2, d: 3 } }), digest({ b: { d: 3, c: 2 }, a: 1 }));
  const values: unknown[] = [null, false, 0, '', '0', 'null', [], {}, [0], ['0'], { a: null }];
  assert.equal(new Set(values.map(digest)).size, values.length);
});

test('digest rejects data it cannot identify', () => {
  for (const value of [undefined, NaN, new Date(0), new Uint8Array(1), ['\ud800']]) {
    assert.throws(() => digest(value));
  }
});

test('newId returns distinct 32-digit identifiers', () => {
  const ids = Array.from({ length: 1000 }, newId);
  for (const id of ids) assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(new Set(ids).size, ids.length);
});
