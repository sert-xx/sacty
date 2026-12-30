import assert from 'node:assert/strict';
import { test } from 'node:test';

import { maxOperation } from '@sacty/contracts/policy';

import { canonicalObject } from '../../src/policy.js';

test('equal objects give equal text', () => {
  const text = '{"a":[null,false,{"a":1,"b":2}],"z":3}';
  assert.equal(canonicalObject('{ "z":3, "a":[null,false,{"b":2,"a":1}] }'), text);
  assert.equal(canonicalObject(text), text);
});

test('an ambiguous or oversized operation is rejected', () => {
  for (const bad of [
    '',
    'null',
    '17',
    '[]',
    '{}{}',
    '{"items":[{"n":0,"n":1}]}',
    // Neighboring integers of this size would be read as the same number.
    '{"id":9007199254740993}',
    `${' '.repeat(maxOperation)}{}`,
    `{"a":"${'あ'.repeat(maxOperation / 2)}"}`,
  ]) {
    assert.equal(canonicalObject(bad), undefined, bad.slice(0, 40));
  }
});
