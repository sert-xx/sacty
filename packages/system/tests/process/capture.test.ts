import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Capture } from '../../src/process/capture.js';

test('keeps the head for every way of splitting the output', () => {
  const data = Buffer.from('0123456789');
  for (const limit of [0, 1, 9, 10, 11]) {
    for (const step of [1, 3, 10]) {
      const capture = new Capture(limit);
      for (let i = 0; i < data.length; i += step) capture.add(data.subarray(i, i + step));
      assert.deepEqual(capture.bytes(), data.subarray(0, limit));
      assert.equal(capture.truncated, limit < data.length);
    }
  }
});

test('returned bytes do not change with later output', () => {
  const capture = new Capture(100);
  capture.add(Buffer.from('first'));
  const before = capture.bytes();
  capture.add(Buffer.from('second'));
  assert.equal(before.toString(), 'first');
  assert.equal(capture.bytes().toString(), 'firstsecond');
});
