import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateNewInput } from '../../src/input.js';

const typed = { project: 'stock', title: '残数の下限' };

test('a request can repeat what was shown about its images, and only in the form it was shown', () => {
  const run = 'd'.repeat(64);
  assert.deepEqual(validateNewInput({ ...typed, run }), { ...typed, run });
  assert.deepEqual(validateNewInput({ ...typed, run: '' }), typed);
  for (const damaged of [run.slice(1), run.toUpperCase(), 'node:22']) {
    assert.throws(() => validateNewInput({ ...typed, run: damaged }), /確認値/, damaged);
  }
  assert.throws(() => validateNewInput({ ...typed, run: null }), /項目と値/);
});
