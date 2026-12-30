import assert from 'node:assert/strict';
import { once } from 'node:events';
import { closeSync, writeSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { openSharedOutput } from '../../src/process/shared-output.js';

const timeout = 10_000;

test('ends when the last writer closes, even after a silence', { timeout }, async (t) => {
  const { reader, writer } = await openSharedOutput();
  t.after(() => reader.destroy());
  let output = '';
  reader.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const closed = once(reader, 'close');
  for (const text of ['first,', 'last']) {
    const received = once(reader, 'data');
    writeSync(writer, text);
    await received;
    await sleep(100);
  }
  assert.equal(reader.closed, false);
  closeSync(writer);
  await closed;
  assert.equal(output, 'first,last');
  assert.equal(reader.readableEnded, true);
});

const states: Readonly<Record<string, (reader: Readable) => unknown>> = {
  unused: () => undefined,
  reading: (reader) => reader.read(),
  waiting: async (reader) => {
    reader.read();
    await sleep(100);
  },
};

for (const [state, prepare] of Object.entries(states)) {
  test(`can be given up while ${state}, although a writer remains`, { timeout }, async () => {
    const { reader, writer } = await openSharedOutput();
    try {
      await prepare(reader);
      const closed = once(reader, 'close');
      reader.destroy();
      await closed;
      // Nobody holds the other end any more.
      assert.throws(() => writeSync(writer, 'late'), { code: 'EPIPE' });
    } finally {
      closeSync(writer);
    }
  });
}
