import assert from 'node:assert/strict';
import test from 'node:test';

import { StoreError } from '@sacty/contracts/store';

import { ApplicationError } from '../src/errors.js';
import { executionCode, publicationFailure, unconfirmedWrite } from '../src/ports.js';

function failure(fields: object): Error {
  return Object.assign(new Error('synthetic'), fields);
}

test('only the stated cause of a backend counts as one', () => {
  assert.equal(executionCode(failure({ code: 'unavailable' })), 'unavailable');
  assert.equal(executionCode(failure({ code: 'conflict' })), 'conflict');
  assert.equal(executionCode(new StoreError('conflict')), undefined);
  assert.equal(executionCode(new ApplicationError('conflict')), undefined);
  assert.equal(executionCode(failure({ code: 'ENOENT' })), undefined);
  assert.equal(executionCode(failure({})), undefined);
  assert.equal(executionCode('unavailable'), undefined);
});

test('a draft may exist unless the adapter rules it out', () => {
  assert.equal(publicationFailure(failure({ code: 'collision' })), 'blocked');
  assert.equal(publicationFailure(failure({ code: 'changed' })), 'blocked');
  assert.equal(publicationFailure(failure({ code: 'previous_merged' })), 'overtaken');
  assert.equal(publicationFailure(failure({ code: 'refused' })), 'refused');
  assert.equal(publicationFailure(failure({ code: 'base_moved' })), 'refused');
  assert.equal(publicationFailure(failure({ code: 'settings' })), 'refused');
  assert.equal(publicationFailure(failure({ code: 'renamed' })), 'refused');
  assert.equal(publicationFailure(failure({ code: 'unwritten' })), 'unwritten');
  for (const error of [
    failure({ code: 'unavailable' }),
    failure({ code: 'ECONNRESET' }),
    failure({}),
    new ApplicationError('not_ready'),
    new DOMException('expired', 'TimeoutError'),
    { code: 'refused' },
    undefined,
  ]) {
    assert.equal(publicationFailure(error), 'unknown');
  }
});

test('a page counts as written unless the adapter rules it out', () => {
  for (const code of ['secret', 'changed', 'unreadable', 'unreachable', 'rejected']) {
    assert.equal(unconfirmedWrite(failure({ code })), undefined);
  }
  assert.deepEqual(unconfirmedWrite(failure({ code: 'unknown', id: 'page' })), { id: 'page' });
  assert.deepEqual(unconfirmedWrite(failure({ code: 'unknown' })), {});
  assert.deepEqual(unconfirmedWrite(failure({ code: 'ECONNRESET', id: '' })), {});
  assert.deepEqual(unconfirmedWrite(new DOMException('expired', 'TimeoutError')), {});
  assert.deepEqual(unconfirmedWrite(undefined), {});
});
