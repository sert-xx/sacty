import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { maxResponse } from '@sacty/contracts/job';
import type { Request, Result, Spec } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import { validateStatus } from '@sacty/domain/job';

import { AttemptServer, serveAttempt } from '../src/server.js';
import type { Run } from '../src/server/attempt.js';
import { exchange } from '../src/server/client.js';
import type { Operation } from '../src/server/message.js';
import { sample, secret } from './prompt/requests.js';
import { ControlledRuns, directory, encoded, listening, success } from './server/support.js';

const request = sample('implement');
const { id } = request;
const spec: Spec = { id, stage: 'implement', image: 'worker', ttl_seconds: 60 };

const serverWith = (run: Run): AttemptServer => new AttemptServer(spec, run, new AbortController().signal);

/** Runs one attempt to its end, as the client sees it. */
async function finished(run: Run): Promise<Result> {
  const server = serverWith(run);
  server.submit(request);
  await server.idle();
  const status: unknown = JSON.parse(canonicalJson(server.status));
  validateStatus(status, id);
  assert.ok(status.result);
  return status.result;
}

test('an attempt starts only once, however often it is sent', async () => {
  const runs = new ControlledRuns();
  const server = serverWith(runs.run);
  assert.deepEqual(server.status, { id, phase: 'ready' });
  const phases = Array.from({ length: 30 }, () => server.submit(request).phase);
  assert.deepEqual([...new Set(phases)], ['running']);

  runs.calls[0].finish(success);
  await server.idle();
  // A later attempt to send it has less time left and may carry a new credential.
  const again: Request = {
    ...request,
    timeout_seconds: 3,
    credential: { mode: 'api-key', value: 'renewed-synthetic-value' },
  };
  assert.deepEqual(server.submit(again), { id, phase: 'finished', result: success });
  assert.equal(runs.calls.length, 1);
});

test('no other request can take the place of the attempt', () => {
  const runs = new ControlledRuns();
  const server = serverWith(runs.run);
  const foreign = [{ ...request, id: 'c'.repeat(32) }, sample('plan'), { ...request, version: 2 }, null];
  for (const value of foreign) assert.throws(() => server.submit(value));
  assert.equal(server.status.phase, 'ready');

  server.submit(request);
  assert.throws(() => server.submit(sample('implement', { title: '別の依頼' })), /一致しません/);
  assert.equal(runs.calls.length, 1);
});

test('an unexpected failure ends the attempt without its reason', async () => {
  const result = await finished(() => Promise.reject(new Error(secret)));
  assert.equal(result.problem?.code, 'process');
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('a result that no client could read is replaced, but its usage stays', async () => {
  for (const summary of ['a'.repeat(maxResponse), '\ud800']) {
    const result = await finished(async () => ({ ...success, summary }));
    assert.equal(result.problem?.code, 'output_limit');
    assert.deepEqual(result.usage, success.usage);
    assert.equal(result.summary, undefined);
  }
});

test('the result outlives the client that sent the request', async (t) => {
  const path = join(await directory(t), 'socket');
  const stop = new AbortController();
  t.after(() => stop.abort());
  const runs = new ControlledRuns();
  const served = serveAttempt(spec, runs.run, { path, signal: stop.signal });
  await listening(path);
  const call = async (operation: Operation, input = Readable.from([])): Promise<unknown> =>
    JSON.parse((await exchange(path, operation, input)).toString());

  // Neither a client that is gone nor one with half of the data starts anything.
  const half = `P${canonicalJson(request).slice(0, -9)}`;
  const gone = connect({ path });
  await new Promise<void>((resolve) => gone.write(half, () => resolve()));
  gone.destroy();
  await assert.rejects(call('start', Readable.from([Buffer.from(half.slice(1))])));
  assert.deepEqual(await call('status'), { id, phase: 'ready' });
  assert.equal(runs.calls.length, 0);

  assert.deepEqual(await call('start', encoded(request)), { id, phase: 'running' });
  assert.deepEqual(await call('status'), { id, phase: 'running' });
  assert.equal(runs.calls[0].signal?.aborted, false);
  assert.deepEqual(runs.calls[0].request, request);
  runs.calls[0].finish(success);
  const done = { id, phase: 'finished', result: success };
  assert.deepEqual(await call('status'), done);
  assert.deepEqual(await call('start', encoded(request)), done);
  assert.equal(runs.calls.length, 1);
  stop.abort();
  await served;
});

test('the end of the server interrupts a running attempt', async (t) => {
  const path = join(await directory(t), 'socket');
  const stop = new AbortController();
  const runs = new ControlledRuns();
  const served = serveAttempt(spec, runs.run, { path, signal: stop.signal });
  await listening(path);
  await exchange(path, 'start', encoded(request));
  stop.abort();
  await served;
  assert.equal(runs.calls[0].signal?.aborted, true);
});

test('refuses an environment that is not valid', async (t) => {
  const path = join(await directory(t), 'socket');
  const { signal } = new AbortController();
  for (const change of [{ id: 'short' }, { stage: 'other' }, { ttl_seconds: 4 }]) {
    await assert.rejects(serveAttempt({ ...spec, ...change }, new ControlledRuns().run, { path, signal }));
  }
});
