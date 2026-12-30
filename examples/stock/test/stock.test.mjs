import test from 'node:test';
import assert from 'node:assert/strict';
import { remaining } from '../src/stock.mjs';

test('通常の出庫では出庫数を引く', () => {
  assert.equal(remaining(9, 4), 5);
});

test('在庫を使い切ると残数は 0 になる', () => {
  assert.equal(remaining(4, 4), 0);
});

test('出庫数が在庫を超えても負の残数を表示しない', () => {
  assert.equal(remaining(2, 5), 0);
  assert.equal(remaining(0, 1), 0);
});
