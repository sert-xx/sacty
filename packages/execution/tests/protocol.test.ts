import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TransferLimitError } from '../src/errors.js';
import { createCall, encodeCall } from '../src/http/messages.js';
import { encodeMessage } from '../src/protocol.js';
import { bound } from './http/support.js';

test('data over the transfer limit is refused as such before it is sent', () => {
  // Three bytes for each character, so the limit has to count bytes.
  const value = { title: '在庫' };
  const call = createCall('ensure', { spec: bound });
  const encoders: [string, (maxBytes?: number) => string | Buffer][] = [
    ['runtime', (maxBytes) => encodeMessage(value, maxBytes)],
    ['manager', (maxBytes) => encodeCall(call, maxBytes)],
  ];
  for (const [receiver, encode] of encoders) {
    const size = Buffer.byteLength(encode());
    assert.equal(Buffer.byteLength(encode(size)), size, receiver);
    assert.throws(
      () => encode(size - 1),
      (error: unknown) => error instanceof TransferLimitError && error.code === 'invalid',
      receiver,
    );
  }
});
