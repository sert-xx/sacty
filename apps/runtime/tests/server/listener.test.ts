import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { exchange } from '../../src/server/client.js';
import { listen, type Service } from '../../src/server/listener.js';
import { directory, listening } from './support.js';

const nothing = (): Readable => Readable.from([]);

const echo: Service = {
  answer: async (message) => (message.length === 0 ? undefined : `reply to ${message.toString()}`),
  idle: async () => undefined,
};

async function start(t: TestContext, service = echo) {
  const path = join(await directory(t), 'socket');
  const stop = new AbortController();
  const served = listen({ path, seconds: 60, signal: stop.signal }, () => service);
  t.after(() => stop.abort());
  await listening(path);
  return { path, stop, served };
}

test('answers over a socket that only its owner can use, and removes it at the end', async (t) => {
  const { path, stop, served } = await start(t);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await exchange(path, 'status', nothing())).toString(), 'reply to G');
  const input = Readable.from([Buffer.from('{"a":'), Buffer.from('1}')]);
  assert.equal((await exchange(path, 'start', input)).toString(), 'reply to P{"a":1}');
  stop.abort();
  await served;
  assert.equal(existsSync(path), false);
});

test('a client fails if it gets no reply or finds no server', async (t) => {
  const { path } = await start(t);
  await assert.rejects(exchange(path, 'runtime-exchange', nothing()), /受け付けません/);
  await assert.rejects(exchange(`${path}-other`, 'status', nothing()), /ENOENT/);
});

test('a failing answer only closes its own connection', async (t) => {
  const failing: Service = { ...echo, answer: () => Promise.reject(new Error('synthetic')) };
  const { path } = await start(t, failing);
  await assert.rejects(exchange(path, 'status', nothing()));
  await assert.rejects(exchange(path, 'status', nothing()), /受け付けません/);
});

test('never takes over the socket of another server', async (t) => {
  const { path } = await start(t);
  const { signal } = new AbortController();
  await assert.rejects(
    listen({ path, seconds: 60, signal }, () => echo),
    /EADDRINUSE/,
  );
  assert.equal((await exchange(path, 'status', nothing())).toString(), 'reply to G');
});

test('refuses connections above the limit until one is closed', async (t) => {
  const { path } = await start(t);
  const idle = Array.from({ length: 4 }, () => connect({ path }));
  t.after(() => idle.forEach((socket) => socket.destroy()));
  await Promise.all(idle.map((socket) => once(socket, 'connect')));
  await assert.rejects(exchange(path, 'status', nothing()));
  idle[0].destroy();
  await once(idle[0], 'close');
  await sleep(50);
  assert.equal((await exchange(path, 'status', nothing())).toString(), 'reply to G');
});

test('ends after its time and interrupts the attempts', async (t) => {
  const path = join(await directory(t), 'socket');
  const { signal } = new AbortController();
  let lifetime: AbortSignal | undefined;
  await listen({ path, seconds: 0.05, signal }, (given) => {
    lifetime = given;
    return echo;
  });
  assert.equal(lifetime?.aborted, true);
  assert.equal(existsSync(path), false);
});

test('does not start after the end, and does not wait forever for an attempt', async (t) => {
  const path = join(await directory(t), 'socket');
  await listen({ path, seconds: 60, signal: AbortSignal.abort() }, () => assert.fail('started'));
  const hanging: Service = { ...echo, idle: () => new Promise(() => undefined) };
  const { stop, served } = await start(t, hanging);
  stop.abort();
  const ended = served.then(() => true);
  assert.equal(await Promise.race([ended, sleep(10_000, false, { ref: false })]), true);
});
