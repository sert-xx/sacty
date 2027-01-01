import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isStoreError, StoreError } from '../src/store.js';

test('a missing journal is explained with the product name and the exact settings', () => {
  const error = new StoreError('absent');
  assert.ok(isStoreError(error, 'absent'));
  assert.match(error.message, /^指定した保存先に Sacty の履歴がありません。新しい履歴は作っていません。/);
  // People have to type these names, so they keep their version.
  for (const name of ['-state', '-config', '-driver', '-dsn-ref', 'SACTY_V2_']) {
    assert.ok(error.message.includes(name), name);
  }
});
