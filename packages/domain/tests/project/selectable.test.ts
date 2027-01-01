import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment } from '@sacty/contracts/config';

import { adviseSelection } from '../../src/project/selectable.js';

const unit = ['node', '--test'];
const offering = (...selectable_checks: string[][]): Environment => ({ image: 'app:1', selectable_checks });
const always: Environment = { image: 'app:1', checks: [unit] };

test('the advice says who does what and where, but repeats no check', () => {
  const registered = { nodejs: offering(unit, ['audit', '--token=synthetic']) };
  const advice = adviseSelection({}, registered) ?? '';
  assert.match(advice, /編集者が、.*selectable_checks.*運用者に確かめ、.*repositories\.yaml .*checks に/);
  assert.match(advice, /なければ、運用者が.*selectable_checks に検証を追加/);
  assert.doesNotMatch(advice, /node|--test|audit|token|synthetic/);
});

test('there is no advice if nothing has to be selected or nothing can be', () => {
  const offered = { nodejs: offering(unit) };
  assert.equal(adviseSelection({ checks: [unit] }, offered), undefined);
  // The operator always runs a check in one of them, so the target can be used as it is.
  assert.equal(adviseSelection({}, { ...offered, strict: always }), undefined);
  assert.notEqual(adviseSelection({ environments: ['nodejs'] }, { ...offered, strict: always }), undefined);
  assert.equal(adviseSelection({}, { bare: { image: 'app:1' } }), undefined);
  assert.equal(adviseSelection({ environments: ['constructor'] }, offered), undefined);
  assert.equal(adviseSelection({}), undefined);
});
