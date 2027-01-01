import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { outbound } from '../src/outbound.js';

function clock(t: TestContext) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return (elapsed: number) => {
    now += elapsed;
    t.mock.timers.tick(elapsed);
  };
}

test('one rolling second across paths and accounts, independent platforms and origins', async (t) => {
  const tick = clock(t);
  const starts: number[] = [];
  const send = async () => starts.push(performance.now());
  const site = 'https://example.invalid';
  const batch = (length: number) =>
    Array.from({ length }, (_, i) => outbound('jira', site + '/rest/' + i, send));
  await Promise.all(batch(6));
  tick(600);
  const pending = batch(12);
  assert.equal(starts.length, 10);
  await outbound('confluence', site + '/wiki', async () => {});
  await outbound('jira', 'https://other.invalid/', async () => {});
  tick(399);
  assert.equal(starts.length, 10);
  tick(1);
  assert.deepEqual(starts.slice(10), Array(6).fill(1000));
  tick(599);
  assert.equal(starts.length, 16);
  tick(1);
  await Promise.all(pending);
  assert.deepEqual(starts.slice(16), [1600, 1600]);
  tick(1000);
});

test('failed requests count once, cancelled waits count zero, a late timer cannot spend a backlog', async (t) => {
  const tick = clock(t);
  const starts: number[] = [];
  const request = (id: number, signal?: AbortSignal) =>
    outbound(
      'github',
      'https://CODE.invalid:443/repos/' + id,
      async () => {
        starts.push(id);
        if (id === 1) throw new Error('refused');
      },
      { signal },
    );
  const stop = new AbortController();
  const jobs = Array.from({ length: 23 }, (_, id) => request(id, id === 10 ? stop.signal : undefined));
  const results = Promise.allSettled(jobs);
  stop.abort();
  await assert.rejects(jobs[10], { name: 'AbortError' });
  await assert.rejects(request(23, stop.signal), { name: 'AbortError' });
  assert.equal(starts.length, 10);
  tick(5000);
  assert.deepEqual(starts.slice(10), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  tick(999);
  assert.equal(starts.length, 20);
  tick(1);
  assert.equal((await results).filter((item) => item.status === 'rejected').length, 2);
  assert.deepEqual(starts.slice(20), [21, 22]);
  tick(1000);
});

test('synchronous setup before the first actual send must not shorten its window', async (t) => {
  const tick = clock(t);
  let sent = 0;
  const pending = Array.from({ length: 11 }, () =>
    outbound('github', 'https://enterprise.invalid', async () => {
      if (!sent) tick(2);
      return ++sent;
    }),
  );
  tick(998);
  assert.equal(sent, 10);
  tick(2);
  await Promise.all(pending);
  assert.equal(sent, 11);
  tick(1000);
});

test('a separate worker may still send its last request just before it fails', async (t) => {
  const tick = clock(t);
  const site = 'https://pages.invalid';
  const worker = Promise.withResolvers<void>();
  const active = outbound('confluence', site, () => worker.promise, { reserveUntilDone: 5 });
  tick(2000);
  let reads = 0;
  const requests = Array.from({ length: 6 }, () => outbound('confluence', site + '/wiki', async () => ++reads));
  assert.equal(reads, 5);
  tick(600);
  worker.reject(new Error('lost reply'));
  await assert.rejects(active, /lost reply/);
  tick(399);
  assert.equal(reads, 5);
  tick(1);
  await Promise.all(requests);
  assert.equal(reads, 6);
  // The five reads expired, but the worker's five slots have not.
  const next = Array.from({ length: 5 }, () => outbound('confluence', site, async () => ++reads));
  assert.equal(reads, 10);
  tick(600);
  await Promise.all(next);
  assert.equal(reads, 11);
  tick(1000);
});
