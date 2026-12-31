import assert from 'node:assert/strict';
import { test } from 'node:test';

import { commandError, ExecutionError } from '../src/errors.js';

test('a refused access names everything that a person can check, and never quotes the CLI', () => {
  // A manager only answers with the code, so none of these can be called the cause.
  const { message } = new ExecutionError('access');
  for (const part of ['認証', '権限', 'イメージ', '取得元', '取得範囲'])
    assert.ok(message.includes(part), part);

  const refused = commandError('unauthorized: synthetic-credential');
  assert.deepEqual([refused.code, refused.message], ['access', message]);
});

test('a source that cannot be fetched may be too large, and the message says where to narrow it', () => {
  const { message } = new ExecutionError('source');
  for (const part of ['認証', '対象パス', '読み取り権限', '可能性もあります'])
    assert.ok(message.includes(part), part);
  for (const part of ['source_paths', 'repositories.yaml', '運用設定の projects', '新しく依頼してください'])
    assert.ok(message.includes(part), part);
  assert.match(message, /権限を広げたり同じ範囲で再試行したりせず/);
  // The limits belong to the runtime, whose version can differ.
  assert.doesNotMatch(message, /\d/);
});
