import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotDispatched, type Location, type Invocation } from '@sacty/contracts/operations';
import { outbound } from '@sacty/system/outbound';
import { localOperation } from '../src/operations.js';
import { limitOperations } from '../src/operations/limit.js';

const location: Location = {
  backend: { kind: 'docker', image: 'test' },
  registration: {
    adapter: 'json-field',
    route: 'standard',
    project: 'example',
    backend: 'local',
    resource: 'https://board.invalid/title',
    field: 'title',
    label: 'Title',
    effect: 'Change a title',
  },
};
const change: Invocation = {
  action: 'replace',
  connection: 'edit',
  route: 'standard',
  destination: 'board',
  key: 'first',
  until: 60_000,
};

test('separate workers share the site allowance and never start an expired or cancelled change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1 });
  t.mock.method(performance, 'now', () => Date.now());
  const starts: string[] = [];
  const launch = limitOperations(async (_, call) => starts.push(call.key));
  await Promise.all(['first', 'second', 'third'].map((key) => launch(location, { ...change, key })));

  // Three changes reserve nine requests. An additional change cannot use the one left.
  const stop = new AbortController();
  const cancelled = launch(location, { ...change, key: 'cancelled' }, stop.signal);
  const expired = launch(location, { ...change, key: 'expired', until: 500 });
  const read = launch(location, { ...change, action: 'inspect', key: 'read' });
  stop.abort();
  await assert.rejects(cancelled, NotDispatched);
  assert.deepEqual(starts, ['first', 'second', 'third']);
  t.mock.timers.tick(1000);
  await assert.rejects(expired, NotDispatched);
  await read;
  assert.deepEqual(starts, ['first', 'second', 'third', 'read']);
  t.mock.timers.tick(1000);
});

test('a Manager does not start a container for a caller that disconnected while waiting', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1 });
  t.mock.method(performance, 'now', () => Date.now());
  const busy = Promise.withResolvers<void>();
  const first = outbound('json-field', location.registration.resource, () => busy.promise, {
    reserveUntilDone: 10,
  });
  let connected = true;
  let calls = 0;
  const launch = localOperation(
    async () => 'test-only',
    async () => {
      calls++;
      throw new Error('unexpected container');
    },
    () => connected,
  );
  const pending = launch(location, change);
  connected = false;
  busy.resolve();
  await first;
  t.mock.timers.tick(1000);
  await assert.rejects(pending, NotDispatched);
  assert.equal(calls, 0);
  t.mock.timers.tick(1000);
});

test('an expiring change leaves the queue even while another worker is still running', async (t) => {
  const busy = Promise.withResolvers<void>();
  const first = outbound('json-field', location.registration.resource, () => busy.promise, {
    reserveUntilDone: 10,
  });
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const launch = limitOperations(async () => assert.fail('expired'));
  const pending = launch(location, { ...change, until: Date.now() + 5000 });
  deadline.abort();
  await assert.rejects(pending, NotDispatched);
  busy.resolve();
  await first;
});
