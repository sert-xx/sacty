import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownedLedger } from '../src/ownership.js';

test('a field or page without an unresolved write can move from operator settings to Git once', () => {
  const direct = { project: 'inventory' };
  const url = 'https://github.com/example/inventory.git';
  assert.equal(ownedLedger({ ...direct, pending: 'wait' }, direct.project, url), undefined);
  assert.equal(ownedLedger(direct, 'other', url), undefined);
  assert.equal(ownedLedger(direct, direct.project), direct);
  const moved = ownedLedger(direct, direct.project, url);
  assert.deepEqual(moved, { ...direct, origin: url });
  assert.equal(ownedLedger(moved, direct.project), undefined);
  assert.equal(ownedLedger(moved, direct.project, 'https://github.com/example/replacement.git'), undefined);
  assert.equal(ownedLedger(moved, direct.project, url), moved);
  assert.equal(Object.hasOwn(direct, 'origin'), false);
});
