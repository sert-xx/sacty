import assert from 'node:assert/strict';
import { test } from 'node:test';

import { commandError, ExecutionError } from '../src/errors.js';

test('a refused access names everything that a person can check, and never quotes the CLI', () => {
  // A manager only answers with the code, so none of these can be called the cause.
  const { message } = new ExecutionError('access');
  for (const part of ['認証', '権限', 'イメージ', '取得元']) assert.ok(message.includes(part), part);

  const refused = commandError('unauthorized: synthetic-credential');
  assert.deepEqual([refused.code, refused.message], ['access', message]);
});
