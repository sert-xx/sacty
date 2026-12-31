import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import type { Ports } from '@sacty/application/ports';
import type { Task } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import type { OpenedService, StartOptions } from '../src/start.js';
import {
  advance,
  connectedSettings,
  createPlace,
  createWorker,
  input,
  openWith,
  visitor,
} from './worker-support.js';

const permitted = `${connectedSettings}pr_first: [example/shop]\n`;
/** A drain that never becomes idle has to fail instead of keeping the test run open. */
const limit = { timeout: 120_000 };

interface Place {
  paths: StartOptions;
  open: () => Promise<OpenedService>;
  /** Every task for which GitHub was asked to create a draft. */
  sent: string[];
  /** Verified, but the scheduler ended before it could begin their publication. */
  left: string[];
}

async function leaveBehind(t: TestContext): Promise<Place> {
  const { paths } = await createPlace(t, permitted);
  const worker = createWorker();
  worker.stock = '0\n';
  const sent: string[] = [];
  const github: Ports['github'] = {
    issue: async () => assert.fail('no issue was given'),
    publish: async ({ task }) => {
      sent.push(task.id);
      return `https://github.com/example/shop/pull/${sent.length}`;
    },
    inspectPullRequest: async () => ({ head: 'a'.repeat(40), status: 'open', draft: true }),
  };
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github });

  const left: string[] = [];
  for (const key of ['first', 'second']) {
    const { service, close } = await open();
    const { id } = await service.create(input, key, visitor);
    await close();
    const { state, problem } = await advance(open, id);
    assert.equal(state, 'ready', problem?.message);
    left.push(id);
  }
  assert.deepEqual(sent, []);
  return { paths, open, sent, left };
}

/** Saves newer tasks that differ from the ones left behind only by these changes. */
async function addNewer({ paths, left }: Place, others: Partial<Task>[]): Promise<void> {
  const store = await openStore({ driver: 'sqlite', directory: paths.state });
  try {
    const { body, input_hash } = await store.get(left[0]);
    for (const [number, changes] of others.entries()) {
      // In the order of the IDs, they also come before the ones left behind.
      const id = number.toString(16).padStart(32, '0');
      const other: Task = { ...body, ...changes, id };
      const draft = { id, key: id, input_hash, state: other.state, revision: 0, body: other };
      await store.save(draft, { kind: 'created', detail: '' });
    }
  } finally {
    await store.close();
  }
}

const repeat = (count: number, changes: Partial<Task>): Partial<Task>[] =>
  Array.from({ length: count }, () => changes);

test('a start resumes every publication left behind, however many tasks are newer', limit, async (t) => {
  const place = await leaveBehind(t);
  const { open, sent, left } = place;
  const url = 'https://github.com/example/shop/pull/9';
  await addNewer(place, [
    // Failed, interrupted, unknown and published. Only a person goes on with any of them.
    { problem: { code: 'publish', message: '公開できませんでした' } },
    { state: 'publishing', action_at: 1 },
    { state: 'publishing', action_at: 1, problem: { code: 'publish_unconfirmed', message: '未確認です' } },
    { state: 'published', action_at: 1, published_url: url },
    // They wait for a person, and there are more of them than are read at a time.
    ...repeat(120, { pr_first: undefined }),
    ...repeat(120, { state: 'delivered' }),
  ]);

  const { service, close } = await open();
  t.after(close);
  const latest = await service.list(200);
  assert.equal(latest.length, 200);
  assert.ok(latest.every(({ id }) => !left.includes(id)));

  await service.work(true, t.signal);
  assert.deepEqual(sent.toSorted(), left.toSorted());
  for (const id of left) assert.equal((await service.get(id)).state, 'published');
  const others = (await service.list(999)).filter(({ id }) => !left.includes(id));
  assert.equal(others.length, 244);
  assert.ok(others.every(({ revision }) => revision === 1));

  await service.work(true, t.signal);
  assert.equal(sent.length, left.length);
});

test('a withdrawn permission holds back old publications, and its return starts none', limit, async (t) => {
  const place = await leaveBehind(t);
  const { paths, open, sent, left } = place;
  await addNewer(place, repeat(240, { state: 'delivered' }));

  for (const settings of [connectedSettings, permitted]) {
    await writeFile(paths.config, settings);
    const { service, close } = await open();
    try {
      await service.work(true, t.signal);
      for (const id of left) {
        const { state, problem } = await service.get(id);
        assert.deepEqual([state, problem?.code], ['ready', 'publish']);
      }
    } finally {
      await close();
    }
    assert.deepEqual(sent, []);
  }
});
