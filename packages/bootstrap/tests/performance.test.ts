import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Service } from '@sacty/application/service';
import type { Store, TaskDraft, Workset } from '@sacty/contracts/store';
import type { State, Task, TaskRow } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { openService, type StartOptions } from '../src/start.js';
import { settings, tempDir } from './support.js';

// Reports how long the two polled reads take with synthetic tasks in a temporary
// SQLite journal. The times depend on the machine, so they never fail a test.
// "npm test" skips this file. To measure, run
//   SACTY_TEST_PERFORMANCE=1 sh scripts/selected-tests.sh SACTY_TEST_PERFORMANCE
const options = {
  skip: process.env.SACTY_TEST_PERFORMANCE === '1' ? false : 'set SACTY_TEST_PERFORMANCE=1 to measure',
  timeout: 300_000,
};

const warmup = 20;
const runs = 200;
const event = { kind: 'created', detail: '' };

/** The IDs sort in the order of the numbers. */
function draft(number: number, state: State, request: string, changes: Partial<Task> = {}): TaskDraft {
  const id = `task-${String(number).padStart(4, '0')}`;
  const body: Task = {
    id,
    revision: 0,
    created: 0,
    updated: 0,
    input: {
      project: 'shop',
      title: `依頼 ${number}`,
      request,
      mode: 'ask',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state,
    stage: 'respond',
    base: 'c0ffee',
    excluded: 0,
    context_digest: 'd1',
    branch: 'main',
    demo: false,
    agent_names: {},
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...changes,
  };
  return { id, key: id, input_hash: id, state, revision: 0, body };
}

async function openJournal(t: TestContext): Promise<{ paths: StartOptions; store: Store }> {
  const dir = await tempDir(t);
  const paths = { config: join(dir, 'sacty-v2.yaml'), state: join(dir, 'state') };
  await writeFile(paths.config, settings);
  const store = await openStore({ driver: 'sqlite', directory: paths.state });
  t.after(() => store.close());
  return { paths, store };
}

/** Times only `read`, not the preparation or the check of its result. */
async function measure<T>(
  count: number,
  read: () => Promise<T>,
  check: (result: T) => void,
  prepare?: () => Promise<void>,
): Promise<number[]> {
  const times: number[] = [];
  for (let run = 0; run < count; run++) {
    await prepare?.();
    const start = performance.now();
    const result = await read();
    times.push(performance.now() - start);
    check(result);
  }
  return times;
}

function report(t: TestContext, name: string, times: readonly number[]): void {
  const sorted = times.toSorted((a, b) => a - b);
  const rank = (share: number): number => sorted[Math.ceil(share * sorted.length) - 1];
  const mean = times.reduce((sum, time) => sum + time, 0) / times.length;
  const values = Object.entries({ mean, median: rank(0.5), p95: rank(0.95), max: rank(1) });
  const text = values.map(([label, value]) => `${label} ${value.toFixed(3)} ms`).join(', ');
  t.diagnostic(`${name}: ${text} (${times.length} runs, Node.js ${process.version}, ${process.platform})`);
}

test('the time to list 500 tasks with long outputs', options, async (t) => {
  const { paths, store } = await openJournal(t);
  const total = 500;
  const result = { exit: 0, truncated: false, duration_ms: 1 };
  const checks = [
    { command: ['test'], output: 'x'.repeat(12_000), ...result },
    { command: ['lint'], output: 'y'.repeat(12_000), ...result },
  ];
  const create = (number: number) =>
    store.save(draft(number, 'ready', 'synthetic', { stage: 'review', checks }), event);
  let latest = await create(0);
  for (let number = 1; number < total; number++) latest = await create(number);

  // What GET /api/tasks does, without the access check and the connection.
  const list = async (service: Service): Promise<string> => JSON.stringify(await service.rows(total));
  const check = (body: string): void => {
    const rows = JSON.parse(body) as TaskRow[];
    assert.deepEqual([rows.length, rows[0].id, rows[0].revision], [total, latest.id, latest.revision]);
  };

  const first: number[] = [];
  for (let start = 0; start < 5; start++) {
    const { service, close } = await openService(paths);
    try {
      first.push(...(await measure(1, () => list(service), check)));
    } finally {
      await close();
    }
  }
  report(t, 'list, first read after opening', first);

  const { service, close } = await openService(paths);
  t.after(close);
  const read = () => list(service);
  await measure(warmup, read, check);
  report(t, 'list, unchanged', await measure(runs, read, check));

  // Through the other connection, like a change by another process.
  const change = async (): Promise<void> => {
    latest = await store.save(latest, event);
  };
  report(t, 'list, one task changed', await measure(runs, read, check, change));
});

test('the time to read the workset among 1,000 tasks', options, async (t) => {
  const { store } = await openJournal(t);
  const others: State[] = ['running', 'cleaning', 'stopping', 'blocked', 'approved'];
  const states = [...Array<State>(995).fill('queued'), ...others];
  const request = 'x'.repeat(8 * 1024);
  for (const [number, state] of states.entries()) await store.save(draft(number, state, request), event);

  const read = () => store.workset(2);
  const check = ({ active, queued, used }: Workset): void => {
    assert.deepEqual(active.toSorted(), ['task-0995', 'task-0996', 'task-0997']);
    assert.deepEqual(queued, ['task-0000', 'task-0001']);
    assert.equal(used, 3);
  };
  await measure(warmup, read, check);
  report(t, 'workset', await measure(runs, read, check));
});
