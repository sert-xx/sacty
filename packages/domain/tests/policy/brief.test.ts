import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Brief } from '@sacty/contracts/policy';

import { first, short, validateBrief, validateCriteria } from '../../src/policy.js';

const criteria = ['空なら 0 件を返す'];
const brief = (changes: Partial<Brief> = {}): Brief => ({
  goal: '検索結果の件数を表示する',
  criteria,
  approach: ['既存の検索結果から集計する'],
  excludes: [],
  question: '',
  ...changes,
});

test('only stated criteria skip the proposal', () => {
  assert.equal(first('', []), 'plan');
  assert.equal(first('auto', []), 'plan');
  assert.equal(first('auto', criteria), 'implement');
  assert.equal(first('quick', criteria), 'implement');
  assert.equal(first('plan', criteria), 'plan');
  assert.throws(() => first('quick', []), /受け入れ条件が必要/);
  assert.throws(() => first('unsupported', criteria), /進め方が不正/);
});

test('short accepts one line of visible text', () => {
  assert.ok(short('負の残数を 0 と表示する', 100));
  for (const bad of [
    '\x1b[2J',
    'a\nb',
    'a\u2028b',
    'a\u2029b',
    'a\u202eb',
    'a\u2066b',
    'a\ud800',
    '',
    ' \u3000',
  ]) {
    assert.equal(short(bad, 100), false, JSON.stringify(bad));
  }
});

test('short counts characters, not UTF-16 units', () => {
  assert.ok(short('😀'.repeat(10), 10));
  assert.equal(short('😀'.repeat(11), 10), false);
  assert.equal(short('a'.repeat(11), 10), false);
});

test('criteria are one to five distinct sentences', () => {
  validateCriteria(['一', '二', '三', '四', '五']);
  for (const bad of [undefined, null, '一', [], ['一', ' 一 '], ['一', 2], ['改\n行'], ['長'.repeat(141)]]) {
    assert.throws(() => {
      validateCriteria(bad);
    }, /受け入れ条件/);
  }
  assert.throws(() => {
    validateCriteria(['一', '二', '三', '四', '五', '六']);
  }, /1〜5件/);
});

test('a brief keeps the criteria of the requester', () => {
  validateBrief(brief(), criteria);
  assert.throws(() => {
    validateBrief(brief(), ['条件のすり替えを禁止する']);
  }, /欠けています/);
});

test('a brief is limited to 800 characters in total', () => {
  const longest = brief({
    goal: '文'.repeat(100),
    criteria: ['い', 'ろ', 'は', 'に', 'ほ'].map((letter) => letter.repeat(120)),
    approach: ['方'.repeat(100)],
  });
  validateBrief(longest);
  assert.throws(() => {
    validateBrief({ ...longest, question: '？' });
  }, /800文字/);
});

test('parallel work needs independent parts', () => {
  assert.throws(() => {
    validateBrief(brief({ parallel: true }));
  }, /2件以上/);
  validateBrief(brief({ parallel: true, approach: ['画面', '集計'] }));
});

test('a brief must have exactly the agreed form', () => {
  for (const bad of [
    null,
    [],
    'brief',
    { goal: '目的', criteria, approach: ['方針'], excludes: [] },
    { ...brief(), approved: true },
    { ...brief(), excludes: null },
    { ...brief(), parallel: 'yes' },
    { ...brief(), criteria: [1] },
    { ...brief(), goal: ' ' },
    { ...brief(), approach: [] },
    { ...brief(), approach: ['一', '二', '三', '四'] },
    { ...brief(), excludes: ['一', '二', '三', '四'] },
  ]) {
    assert.throws(() => {
      validateBrief(bad);
    }, /目的・方針/);
  }
});
