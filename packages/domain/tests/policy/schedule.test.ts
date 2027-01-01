import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Order } from '@sacty/contracts/policy';

import { assignments, validateSchedule, validOrder } from '../../src/policy.js';

const schedule = { reason: '集計が画面の前提になる', groups: [['集計'], ['画面', '文言']] };
const order: Order = { trigger: '集計がまだない', schedule, group: 2 };

test('a schedule holds up to three groups of distinct work', () => {
  validateSchedule(schedule);
  // The dependency cannot be resolved without a person.
  validateSchedule({ reason: '人の判断が必要', groups: [] });
  for (const bad of [
    null,
    { reason: '理由' },
    { ...schedule, reason: '' },
    { ...schedule, goal: '変更' },
    { ...schedule, groups: [[]] },
    { ...schedule, groups: [['一', '二', '三', '四']] },
    { ...schedule, groups: [['一'], ['二'], ['三'], ['四']] },
    { ...schedule, groups: [['集計'], [' 集計 ']] },
    { ...schedule, groups: [['長'.repeat(141)]] },
    {
      reason: '理',
      groups: [
        ['a', 'b', 'c'],
        ['d', 'e', 'f'],
      ].map((group) => group.map((c) => c.repeat(134))),
    },
  ]) {
    assert.throws(
      () => {
        validateSchedule(bad);
      },
      Error,
      JSON.stringify(bad),
    );
  }
});

test('assignments follow the current group', () => {
  assert.deepEqual(assignments(order), ['画面', '文言']);
  assert.deepEqual(assignments({ ...order, group: 1 }), ['集計']);
  assert.deepEqual(assignments(undefined), []);
  assert.deepEqual(assignments({ trigger: '前提' }), []);
  for (const group of [-1, 0, 3]) assert.deepEqual(assignments({ ...order, group }), []);
  assert.deepEqual(assignments({ ...order, schedule: { reason: '', groups: [['集計']] }, group: 1 }), []);
});

test('an order belongs to one stage and one part', () => {
  assert.ok(validOrder(undefined, 'implement'));
  assert.ok(validOrder(undefined, 'plan'));
  assert.equal(validOrder(undefined, 'replan'), false);

  assert.ok(validOrder({ trigger: '前提', completed: '集計は完了' }, 'replan'));
  assert.equal(validOrder(order, 'replan'), false);
  assert.equal(validOrder({ trigger: '前提' }, 'replan', 1), false);

  assert.ok(validOrder(order, 'implement', 1));
  assert.ok(validOrder(order, 'implement', 2));
  assert.equal(validOrder(order, 'implement', 3), false);
  assert.equal(validOrder(order, 'implement'), false);
  assert.equal(validOrder(order, 'decide', 1), false);

  for (const bad of [
    null,
    { ...order, trigger: '' },
    { ...order, completed: 'a\nb' },
    { ...order, stage: 'plan' },
  ]) {
    assert.equal(validOrder(bad, 'implement', 1), false, JSON.stringify(bad));
  }
});
