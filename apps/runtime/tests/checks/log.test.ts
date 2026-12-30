import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CheckLog, windowSize } from '../../src/checks/log.js';

const gap = '\n…\n';

test('keeps the first and the latest output, however it arrives', () => {
  for (const size of [0, 1, 11_999, 12_000, 12_001, 19_000, 19_001, 190_000, 250_131]) {
    const data = '123456789abcdefgh'.repeat(size / 17 + 1).slice(0, size);
    const cut = data.slice(0, 5_000 - Buffer.byteLength(gap)) + gap + data.slice(-7_000);
    for (const step of [1, 5_000, 32_768, 300_000]) {
      const log = new CheckLog();
      const bytes = Buffer.from(data);
      for (let at = 0; at < size; at += step) log.write(bytes.subarray(at, at + step));
      assert.equal(log.truncated, size > windowSize);
      assert.equal(log.text(), size > windowSize ? cut : data, `size ${size}, step ${step}`);
    }
  }
});

test('invalid bytes never make the text longer than the window', () => {
  const log = new CheckLog();
  log.write(Buffer.alloc(20_000, 0xff));
  assert.equal(log.text(), `?${gap}?`);

  const mixed = new CheckLog();
  mixed.write(Buffer.from('負荷試験'.repeat(2_500)));
  mixed.write(Buffer.from([0xff]));
  mixed.write(Buffer.from('完了\n'));
  const text = mixed.text();
  assert.ok(Buffer.byteLength(text) <= windowSize);
  assert.ok(text.startsWith('負荷試験'));
  assert.ok(text.endsWith('負荷試験?完了'));
});
