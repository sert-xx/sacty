import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { OpenedStore, TaskDraft } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { inspectOutstanding, type StartOptions } from '../src/start.js';
import { settings, tempDir } from './support.js';

const { signal } = new AbortController();
const event = { kind: 'created', detail: '' };

function draft(number: number, changes: Partial<Task> = {}): TaskDraft {
  const id = number.toString(16).padStart(32, '0');
  const body: Task = {
    id,
    revision: 0,
    created: 0,
    updated: 0,
    input: {
      project: 'shop',
      title: `依頼 ${number}`,
      request: '',
      mode: 'ask',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state: 'delivered',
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
  return { id, key: id, input_hash: id, state: body.state, revision: 0, body };
}

async function createPlace(t: TestContext): Promise<{ dir: string; paths: StartOptions }> {
  const dir = await tempDir(t);
  const paths = { config: join(dir, 'sacty-v2.yaml'), state: join(dir, 'state') };
  await writeFile(paths.config, settings);
  return { dir, paths };
}

async function openPlace(t: TestContext, { state }: StartOptions): Promise<OpenedStore> {
  const store = await openStore({ driver: 'sqlite', directory: state });
  t.after(() => store.close());
  return store;
}

test('a stopped journal shows the open tasks that the list no longer reaches', async (t) => {
  const { paths } = await createPlace(t);
  const store = await openPlace(t, paths);
  const page_pending = { target: 'guide', ref: 'r@1', revision: 1, preview: 'p', edition: 'e1' };
  // The oldest ones, so that every other task is newer.
  const open = [
    draft(900, { state: 'publishing', action_at: 1 }),
    draft(901, { page_pending }),
    draft(902, { state: 'cleaning' }),
  ];
  for (const task of open) await store.save(task, event);
  // More than the list shows by far, because several of them can have the same time.
  for (let number = 0; number < 240; number++) await store.save(draft(number), event);
  const listed = new Set((await store.list(200)).map(({ id }) => id));
  assert.ok(open.every(({ id }) => !listed.has(id)));

  const before = [await store.saves(), await store.scan('', 999)];
  const report = await inspectOutstanding(paths, signal, {});
  assert.deepEqual([report.place, report.shared, report.total], [paths.state, false, 243]);
  assert.deepEqual(
    report.tasks.map(({ id, concerns }) => [id, concerns]),
    [
      [open[0].id, ['pull']],
      [open[1].id, ['page']],
      [open[2].id, ['environment']],
    ],
  );
  assert.deepEqual([await store.saves(), await store.scan('', 999)], before);
});

test('nothing is reported while the scheduler still runs', async (t) => {
  const { paths } = await createPlace(t);
  const store = await openPlace(t, paths);
  await store.save(draft(1), event);
  await store.withLease(signal, async () => {
    await assert.rejects(inspectOutstanding(paths, signal, {}), { code: 'action', message: /止めてから/ });
  });
  assert.equal((await inspectOutstanding(paths, signal, {})).total, 1);
});

test('a place without a journal is refused and stays as it was', async (t) => {
  const { dir, paths } = await createPlace(t);
  const refused = { code: 'absent', message: /履歴がありません.*-state/ };
  await assert.rejects(inspectOutstanding(paths, signal, {}), refused);
  assert.deepEqual(await readdir(dir), ['sacty-v2.yaml']);
  await assert.rejects(inspectOutstanding({ ...paths, state: '' }, signal, {}), { code: 'invalid' });
});
