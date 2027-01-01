import assert from 'node:assert/strict';
import test from 'node:test';

import { StoreError } from '@sacty/contracts/store';

import { ApplicationError, callPort, checkInput, describeFailure, isApplicationError } from '../src/errors.js';

test('known failures keep their explanation', () => {
  assert.deepEqual(describeFailure(new ApplicationError('scope', '対象のプロジェクトを選んでください')), {
    kind: 'invalid',
    message: '対象のプロジェクトを選んでください',
  });
  const conflict = new StoreError('conflict');
  assert.deepEqual(describeFailure(conflict), { kind: 'conflict', message: conflict.message });
  assert.equal(describeFailure(new StoreError('not_found')).kind, 'not_found');
  assert.equal(describeFailure(new StoreError('database')).kind, 'unavailable');
  assert.equal(describeFailure(new ApplicationError('action')).kind, 'conflict');
});

test('an unknown failure never shows its details', () => {
  for (const error of [new Error('password=synthetic'), new TypeError('x is not a function'), 'synthetic']) {
    const { kind, message } = describeFailure(error);
    assert.equal(kind, 'internal');
    assert.doesNotMatch(message, /synthetic|function/);
  }
});

test('an interruption is reported as a timeout', () => {
  const { reason } = AbortSignal.abort();
  assert.equal(describeFailure(reason).kind, 'timeout');
  assert.equal(describeFailure(new DOMException('expired', 'TimeoutError')).kind, 'timeout');
});

test('the explanation of a rule is shown as invalid input', () => {
  assert.equal(
    checkInput(() => 1),
    1,
  );
  const refuse = (error: Error) => () =>
    checkInput(() => {
      throw error;
    });
  assert.throws(refuse(new Error('進め方が不正です')), { code: 'invalid', message: '進め方が不正です' });
  // A defect of the program is not a mistake of the person.
  assert.throws(refuse(new TypeError('x is not a function')), TypeError);
  assert.throws(refuse(new StoreError('conflict')), StoreError);
});

test('the explanation of an adapter is shown, but not one of the system', async () => {
  const explained = new Error('接続先を確認してください');
  await assert.rejects(
    callPort(() => Promise.reject(explained)),
    { code: 'external', message: explained.message, cause: explained },
  );

  const system = Object.assign(new Error('open /synthetic/path'), { code: 'ENOENT' });
  await assert.rejects(
    callPort(() => Promise.reject(system)),
    (error: unknown) => isApplicationError(error, 'external') && !error.message.includes('/synthetic'),
  );
});

test('outdated content behind a port is a conflict', async () => {
  const outdated = Object.assign(new Error('原文を読み直してください'), { code: 'conflict' });
  await assert.rejects(
    callPort(() => Promise.reject(outdated)),
    (error: unknown) => {
      assert.deepEqual(describeFailure(error), { kind: 'conflict', message: outdated.message });
      return true;
    },
  );
});

test('an aborted call is an interruption, whatever the adapter reports', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(
    callPort(() => Promise.reject(new Error('プロセスが終了しました')), signal),
    { name: 'AbortError' },
  );
});
