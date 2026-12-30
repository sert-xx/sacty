import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PacketGuard } from '../src/server/packet.js';
import type { Value } from '../src/sql.js';

const mebibyte = 1024 * 1024;

/** The guard of one connection. Its limit is fixed, as on a server. */
class Limited {
  questions = 0;
  readonly #guard = new PacketGuard();
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  check(...values: Value[]): Promise<void> {
    return this.#guard.check(values, async () => {
      this.questions += 1;
      return this.#limit;
    });
  }
}

test('statements that fit cost at most one question', async () => {
  const connection = new Limited(4 * mebibyte);
  await connection.check();
  await connection.check('task', 1, null, new Uint8Array(15 * 1024 - 4));
  assert.equal(connection.questions, 0);
  await connection.check(new Uint8Array(mebibyte));
  await connection.check(new Uint8Array(4 * mebibyte - 1024));
  assert.equal(connection.questions, 1);
});

test('refuses what leaves no room for the headers, by the bytes of all values', async () => {
  const connection = new Limited(mebibyte);
  // Three bytes for each character in UTF-8, and four for the name.
  const values = (size: number) => ['name', 'あ'.repeat(1000), new Uint8Array(size - 3004)];
  const refusal = { code: 'too_large', message: /1 KiB .* 1048576 .*max_allowed_packet.* 2 MiB/ };
  await connection.check(...values(mebibyte - 1024));
  for (const size of [mebibyte - 1023, mebibyte - 128, mebibyte - 1, mebibyte]) {
    await assert.rejects(connection.check(...values(size)), refusal);
  }
  await connection.check(...values(mebibyte - 1024));
  assert.equal(connection.questions, 1);
  // The size that the message asks for is enough.
  await new Limited(2 * mebibyte).check(...values(mebibyte));
});

test('a connection with a lower limit does not use the one of another', async () => {
  const [before, after] = [new Limited(2 * mebibyte), new Limited(mebibyte)];
  const data = new Uint8Array(mebibyte);
  await before.check(data);
  await assert.rejects(after.check(data), { code: 'too_large' });
  await before.check(data);
  assert.deepEqual([before.questions, after.questions], [1, 1]);
});

test('a connection lost at the question is not blamed on the size', async () => {
  const lost = new Error('lost');
  await assert.rejects(
    new PacketGuard().check([new Uint8Array(mebibyte)], () => Promise.reject(lost)),
    (error) => error === lost,
  );
});
