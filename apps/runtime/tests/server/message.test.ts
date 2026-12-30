import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { decodeMessage, isOperation, receive } from '../../src/server/message.js';

test('receives everything and keeps no second copy', async () => {
  const chunks = [Buffer.from('synthetic-'), Buffer.from('secret')];
  const message = await receive(Readable.from(chunks), 16);
  assert.equal(message.toString(), 'synthetic-secret');
  assert.ok(chunks.every((chunk) => chunk.every((byte) => byte === 0)));
});

test('refuses a message above the limit or without an end', async () => {
  await assert.rejects(receive(Readable.from([Buffer.alloc(9), Buffer.alloc(8)]), 16), /上限/);
  const stream = new Readable({ read: () => undefined });
  const received = receive(stream, 16);
  stream.push(Buffer.from('half'));
  stream.destroy();
  await assert.rejects(received, /途中/);
});

test('erases a message, also one that is not valid', () => {
  const valid = Buffer.from('{"value":"synthetic"}');
  assert.deepEqual(decodeMessage(valid), { value: 'synthetic' });
  const invalid = ['{"value":"synthetic"', '{"a":1,"a":2}', '\ufeff{}'].map((text) => Buffer.from(text));
  invalid.push(Buffer.from([0x22, 0xff, 0x22]));
  for (const message of invalid) assert.throws(() => decodeMessage(message));
  for (const message of [valid, ...invalid]) assert.ok(message.every((byte) => byte === 0));
});

test('knows exactly the operations of a client', () => {
  for (const name of ['status', 'start', 'runtime-exchange']) assert.equal(isOperation(name), true, name);
  for (const name of ['', 'serve', 'runtime', 'toString']) assert.equal(isOperation(name), false, name);
});
