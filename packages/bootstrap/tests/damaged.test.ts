import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { createService } from '@sacty/application/factory';
import type { Service } from '@sacty/application/service';
import { loadConfig } from '@sacty/config/load';
import type { Backend } from '@sacty/contracts/backend';
import type { Request, Result, Spec, Status } from '@sacty/contracts/job';
import type { Creator, DamagedTask, NewInput, State, Task, TaskRow } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { createPorts } from '../src/ports.js';
import type { OpenedService, StartOptions } from '../src/start.js';
import { git, images, tempDir } from './support.js';

// A single slot, so that a damaged task would block the others if it kept it.
const settings = `version: 1
defaults: {backend: local, orchestration: false, concurrency: 1}
projects:
  shop: {path: ./shop, checks: [[node, --test]]}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}
backends:
  local: {kind: docker, image: 'worker:test'}
`;
const stockFile = 'src/stock.txt';
const input: NewInput = {
  project: 'shop',
  title: '在庫を表示する',
  mode: 'quick',
  criteria: ['在庫がなければ 0 を表示する'],
};
const person: Creator = { id: 'user-1', name: '依頼者', source: 'local' };
const working: ReadonlySet<State> = new Set(['queued', 'running', 'cleaning']);

async function createPlace(t: TestContext): Promise<StartOptions> {
  const dir = await tempDir(t);
  const shop = join(dir, 'shop');
  await mkdir(join(shop, 'src'), { recursive: true });
  await writeFile(join(shop, stockFile), '5\n');
  git(shop, 'init', '-q', '--template=', '--initial-branch=main');
  git(shop, 'add', '--', stockFile);
  git(shop, 'commit', '-qm', 'fixture');
  const config = join(dir, 'sacty-v2.yaml');
  await writeFile(config, settings);
  return { config, state: join(dir, 'state') };
}

function reply({ checks = [] }: Request, { stage }: Spec): Result {
  const usage = { input_tokens: 0, output_tokens: 0 };
  switch (stage) {
    case 'implement': {
      const changes = { [stockFile]: { data: Buffer.from('0\n').toString('base64') } };
      return { summary: '在庫の表示を変更', changes, usage };
    }
    case 'verify': {
      const passed = { exit: 0, output: '成功', truncated: false, duration_ms: 1 };
      return { checks: checks.map((command) => ({ command, ...passed })), usage };
    }
    case 'review':
      return { opinion: { verdict: 'pass', summary: '条件を満たします', findings: [] }, usage };
    default:
      return assert.fail(`${stage} was not expected`);
  }
}

/** Answers at once and notes every attempt that anyone has asked it about. */
function createWorker() {
  const touched = new Set<string>();
  const environments = new Set<string>();
  const results = new Map<string, Result>();
  const status = ({ id }: Spec): Status => {
    touched.add(id);
    const result = results.get(id);
    if (result !== undefined) return { id, phase: 'finished', result };
    return { id, phase: environments.has(id) ? 'ready' : 'missing' };
  };
  const backend: Backend = {
    ensure: async ({ id }) => {
      touched.add(id);
      environments.add(id);
    },
    inspect: async (spec) => status(spec),
    submit: async (spec, request) => {
      results.set(spec.id, reply(request, spec));
      return status(spec);
    },
    remove: async ({ id }) => {
      touched.add(id);
      environments.delete(id);
      results.delete(id);
    },
  };
  return { backend, touched };
}

async function openWith({ config, state }: StartOptions, backend: Backend): Promise<OpenedService> {
  const store = await openStore({ driver: 'sqlite', directory: state });
  const ports = createPorts(await loadConfig(config), store);
  const service = createService({
    ...ports,
    images,
    secrets: { ...ports.secrets, resolve: async () => 'synthetic' },
    execution: { ...ports.execution, open: async () => backend },
  });
  return { service, close: () => store.close() };
}

/** Uses the file directly, like damage from outside or a person who restores it. */
function withDatabase<T>({ state }: StartOptions, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(state, 'sacty-v2.db'));
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** Everything that the journal holds about one task. */
function recorded(paths: StartOptions, id: string): unknown[] {
  return withDatabase(paths, (db) => [
    db.prepare('SELECT * FROM tasks WHERE id=?').all(id),
    db.prepare('SELECT * FROM events WHERE task=? ORDER BY rev').all(id),
    db.prepare('SELECT * FROM objects WHERE task=? ORDER BY name').all(id),
  ]);
}

function replaceBody(paths: StartOptions, id: string, body: string): void {
  withDatabase(paths, (db) => db.prepare('UPDATE tasks SET body=? WHERE id=?').run(body, id));
}

async function settled(service: Service, id: string): Promise<Task> {
  for (const end = Date.now() + 20_000; Date.now() < end; await pause(20)) {
    const task = await service.get(id);
    if (!working.has(task.state)) return task;
  }
  return assert.fail('the work does not come to an end');
}

test('a damaged task stops alone, stays as it is and continues once it is restored', async (t) => {
  const paths = await createPlace(t);
  const { backend, touched } = createWorker();
  const first = await openWith(paths, backend);
  t.after(first.close);
  const { id } = await first.service.create(input, 'broken', person);
  // The first step fixes the image. Then its reserved attempt takes the only slot.
  await first.service.step(id);
  await first.service.step(id);
  const { active, revision } = await first.service.get(id);
  assert.ok(active);
  const healthy = await first.service.create(input, 'healthy', person);
  await first.close();

  const body = withDatabase(paths, (db) => db.prepare('SELECT body FROM tasks WHERE id=?').get(id)?.['body']);
  assert.ok(typeof body === 'string');
  replaceBody(paths, id, body.slice(0, body.length / 2));
  const before = recorded(paths, id);

  const again = await openWith(paths, backend);
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await again.close();
  });
  const { service } = again;
  // The console ends as soon as this does.
  const scheduler = service.work(false, stop.signal);
  scheduler.catch(() => undefined);
  const done = await settled(service, healthy.id);
  assert.equal(done.state, 'ready', done.problem?.message);
  const outcome = scheduler.then(
    () => 'ended',
    () => 'failed',
  );
  assert.equal(await Promise.race([outcome, pause(600, 'alive')]), 'alive');

  const diagnosis = new RegExp(`タスク ${id} .*バックアップ`);
  const lists: (TaskRow | Task | DamagedTask)[][] = [await service.rows(10), await service.list(10)];
  for (const list of lists) {
    assert.deepEqual(list.map((entry) => entry.id).sort(), [id, healthy.id].sort());
    const entry = list.find((known) => known.id === id);
    assert.ok(entry !== undefined && 'damaged' in entry);
    assert.deepEqual([entry.state, entry.revision], ['running', revision]);
    assert.match(entry.damaged, diagnosis);
  }
  const refused = { code: 'damaged', message: diagnosis };
  await assert.rejects(service.detail(id), refused);
  await assert.rejects(service.act(id, { kind: 'cancel', revision }, person), refused);
  await assert.rejects(service.create(input, 'broken', person), refused);

  stop.abort();
  await assert.rejects(scheduler, { name: 'AbortError' });
  await again.close();
  assert.deepEqual(recorded(paths, id), before);
  assert.equal(touched.has(active.spec.id), false);

  replaceBody(paths, id, body);
  const restored = await openWith(paths, backend);
  t.after(restored.close);
  await restored.service.work(true);
  assert.equal((await restored.service.get(id)).state, 'ready');
  assert.equal(touched.has(active.spec.id), true);
});
