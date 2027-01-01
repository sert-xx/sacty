import assert from 'node:assert/strict';
import test from 'node:test';

import { digest, sha256 } from '@sacty/contracts/digest';
import { StoreError, type TaskRecord } from '@sacty/contracts/store';
import type { AttemptRecord, Creator, Task } from '@sacty/contracts/task';

import { evidence, pinName, replacePin } from '../src/evidence.js';
import { issueKey, manualKey, openTasks } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings, requester } from './support.js';

const request = { key: 'key', input_hash: 'hash' };
const event = { kind: 'created', detail: '' };
const colleague: Creator = { ...requester, id: 'user-2', name: '同僚' };

test('a stored task carries its creator and the state of the store', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  const { task, key, input_hash } = await tasks.create(request, newTask(), { event });

  assert.deepEqual(task.created_by, requester);
  assert.deepEqual({ key, input_hash }, request);
  assert.equal(task.revision, 1);
  assert.ok(task.created > 0 && task.updated > 0);
  assert.deepEqual((await tasks.get('task')).task, task);
  assert.deepEqual((await tasks.find('key'))?.task, task);
  assert.deepEqual(await tasks.list(10), [task]);
  assert.equal(await tasks.find('another'), undefined);
  assert.deepEqual(store.events, [event]);
});

test('a task without a known creator is never stored', async () => {
  const store = memoryStore();
  for (const created_by of [
    { ...requester, id: '' },
    { ...requester, source: '' },
  ]) {
    await assert.rejects(openTasks(store).create(request, newTask({ created_by }), { event }), {
      code: 'invalid',
      message: /依頼者/,
    });
  }
  assert.equal(store.records.size, 0);
});

test('a repeated request returns the task of the first person', async () => {
  const tasks = openTasks(memoryStore());
  await tasks.create(request, newTask(), { event });
  const repeated = await tasks.create(request, newTask({ id: 'second', created_by: colleague }), { event });
  assert.equal(repeated.task.id, 'task');
  assert.deepEqual(repeated.task.created_by, requester);

  const different = { ...request, input_hash: 'another' };
  await assert.rejects(tasks.create(different, newTask({ id: 'third' }), { event }), { code: 'key' });
});

test('a stored task changes only through a saved copy', async () => {
  const tasks = openTasks(memoryStore());
  const stored = await tasks.create(request, newTask(), { event });
  assert.throws(() => {
    stored.task.input.lenses.push('scope');
  }, TypeError);

  const next = structuredClone(stored.task);
  next.state = 'paused';
  const saved = await tasks.save(stored, next, { event: { kind: 'paused', detail: '' } });
  assert.equal(saved.task.state, 'paused');
  assert.equal(saved.task.revision, 2);
  assert.equal(stored.task.state, 'queued');

  // The same starting point cannot be used twice.
  await assert.rejects(tasks.save(stored, next, { event }), { code: 'conflict' });
});

test('an operation is stored with the revision that it leads to', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  const created = await tasks.create(request, newTask(), { event });
  assert.equal(created.task.acts, undefined);
  const first = await tasks.save(created, structuredClone(created.task), { event, by: colleague });
  // The scheduler adds nobody, and it keeps the others.
  const second = await tasks.save(first, structuredClone(first.task), { event });
  assert.deepEqual(second.task.acts, [{ revision: 2, by: colleague }]);

  for (const by of [
    { ...colleague, id: '' },
    { ...colleague, source: '' },
  ]) {
    await assert.rejects(tasks.save(second, structuredClone(second.task), { event, by }), {
      code: 'invalid',
      message: /操作した人/,
    });
  }
  const conflicting = tasks.save(first, structuredClone(first.task), { event, by: requester });
  await assert.rejects(conflicting, { code: 'conflict' });
  assert.deepEqual((await tasks.get('task')).task, second.task);
});

test('no change replaces the origin of a task', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  const stored = await tasks.create(request, newTask({ issue_author: colleague }), { event });
  const changes: ((task: Task) => void)[] = [
    (task) => (task.id = 'another'),
    (task) => (task.revision += 1),
    (task) => (task.created_by = colleague),
    (task) => delete task.created_by,
    (task) => (task.issue_author = requester),
    (task) => (task.acts = [{ revision: 1, by: colleague }]),
    (task) => (task.input.project = 'another'),
    (task) => (task.input.issue = 1),
    (task) => (task.input.target = 'web'),
    (task) => (task.definition = { url: 'https://git.example/team/context', commit: 'c', digest: 'd' }),
    (task) => (task.pr_first = true),
  ];
  for (const change of changes) {
    const next = structuredClone(stored.task);
    change(next);
    await assert.rejects(tasks.save(stored, next, { event }), TypeError);
  }
  assert.equal(store.records.get('task')?.revision, 1);
});

test('stored records of attempts never change, and an earlier task never gets any', async () => {
  const tasks = openTasks(memoryStore());
  const record: AttemptRecord = {
    id: 'a',
    revision: 1,
    stage: 'respond',
    digest: 'd1',
    agent: { provider: 'codex', auth: 'subscription' },
    started: 1,
    usage: { status: 'reported', usd: 0.5 },
  };
  const other = { ...record, id: 'b' };
  const stored = await tasks.create(request, newTask({ attempts: [record] }), { event });
  const cheaper: AttemptRecord = { ...record, usage: { status: 'reported', usd: 0.25 } };
  for (const attempts of [undefined, [], [cheaper], [other, record]]) {
    const next = { ...structuredClone(stored.task), attempts };
    await assert.rejects(tasks.save(stored, next, { event }), TypeError);
  }
  const longer = { ...structuredClone(stored.task), attempts: [record, other] };
  assert.deepEqual((await tasks.save(stored, longer, { event })).task.attempts, [record, other]);

  const earlier = await tasks.create({ ...request, key: 'earlier' }, newTask({ id: 'earlier' }), { event });
  const added = { ...structuredClone(earlier.task), attempts: [] };
  await assert.rejects(tasks.save(earlier, added, { event }), TypeError);
});

test('evidence is read only if it matches the digest in the task', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  const checks = { digest: 'version', checks: [] };
  const object = evidence('checks/attempt', checks);
  const seal = digest(checks);
  assert.equal(sha256(object.data), seal);

  const { task } = await tasks.create(request, newTask(), { event, objects: [object] });
  assert.deepEqual(await tasks.read(task, 'checks/attempt', seal), checks);
  await tasks.confirm(task, 'checks/attempt', seal);

  await assert.rejects(tasks.read(task, 'checks/attempt', digest('another')), { code: 'snapshot' });
  await assert.rejects(tasks.read(task, 'checks/attempt', undefined), { code: 'snapshot' });
  await assert.rejects(tasks.read(task, 'checks/missing', seal), { code: 'snapshot' });
  store.contents.set('task/checks/attempt', Buffer.from('{}'));
  await assert.rejects(tasks.confirm(task, 'checks/attempt', seal), { code: 'snapshot' });
});

test('an unreachable store is not mistaken for missing evidence', async () => {
  const unreachable = async (): Promise<never> => {
    throw new StoreError('database');
  };
  const store = memoryStore();
  const { task } = await openTasks(store).create(request, newTask(), { event });
  const tasks = openTasks({ ...store, object: unreachable, byKey: unreachable });
  await assert.rejects(tasks.read(task, 'base', 'seal'), { code: 'database' });
  await assert.rejects(tasks.find('key'), { code: 'database' });
});

test('replaced settings apply from the next revision and keep the earlier ones', async () => {
  const tasks = openTasks(memoryStore());
  const before = pinnedSettings(60);
  const after = pinnedSettings(120);
  const task = newTask({ pin_digest: digest(before) });
  const stored = await tasks.create(request, task, { event, objects: [evidence('pin', before)] });
  assert.equal(pinName(stored.task), 'pin');
  assert.deepEqual(await tasks.pinned(stored.task), before);

  const next = structuredClone(stored.task);
  const object = replacePin(next, after);
  assert.equal(object.name, 'pin/2');
  const saved = await tasks.save(stored, next, { event, objects: [object] });
  assert.equal(saved.task.pin_revision, saved.task.revision);
  assert.deepEqual(await tasks.pinned(saved.task), after);
  assert.deepEqual(await tasks.read(saved.task, 'pin', stored.task.pin_digest), before);
});

test('a task whose amendments do not lead to its criteria is damaged', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  const stored = await tasks.create(request, newTask(), { event });
  const next = structuredClone(stored.task);
  next.amendments = [
    { revision: 2, number: 1, before: '在庫がなければ 0 を表示する', after: '在庫がなければ欠品と表示する' },
  ];
  await tasks.save(stored, next, { event });
  const record = store.records.get('task');
  assert.ok(record?.body.amendments?.[0]);
  assert.equal((await tasks.get('task')).task.amendments?.length, 1);

  record.body.amendments[0].before = '別の条件';
  await assert.rejects(tasks.get('task'), { code: 'damaged' });
  record.body.amendments = [{ revision: 3, number: 2, after: '単位を表示する' }];
  await assert.rejects(tasks.get('task'), { code: 'damaged' });
});

test('a replaced body is damaged, named in the list and never written over by a repeated request', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  await tasks.create(request, newTask(), { event });
  const other = newTask({ id: 'other' });
  const { task: healthy } = await tasks.create({ ...request, key: 'other' }, other, { event });
  const record = store.records.get('task');
  assert.ok(record);

  const { input, ...rest } = record.body;
  const unlisted = { ...rest, input: { ...input, lenses: null } };
  const bodies: unknown[] = [{}, rest, unlisted, { ...record.body, id: 'other' }];
  for (const body of bodies) {
    const changed: TaskRecord = { ...record, body: body as Task };
    store.records.set('task', changed);
    const damaged = { code: 'damaged', message: /タスク task .*バックアップ/ };
    await assert.rejects(tasks.get('task'), damaged);
    await assert.rejects(tasks.find('key'), damaged);
    await assert.rejects(tasks.create(request, newTask({ id: 'third' }), { event }), damaged);
    const [first, second] = await tasks.list(10);
    assert.deepEqual(first, healthy);
    assert.ok('damaged' in second);
    assert.deepEqual([second.id, second.state, second.revision], ['task', 'queued', 1]);
    assert.match(second.damaged, damaged.message);
    assert.equal(store.records.get('task'), changed);
  }
});

test('people have their own keys, but share those of an issue', () => {
  assert.equal(manualKey(requester, 'a'), manualKey({ ...requester, name: '改名' }, 'a'));
  assert.notEqual(manualKey(requester, 'a'), manualKey(colleague, 'a'));
  assert.notEqual(manualKey(requester, 'a'), manualKey({ ...requester, source: 'local' }, 'a'));
  assert.equal(issueKey('Example/Stock', 1), issueKey('example/stock', 1));
  assert.notEqual(issueKey('example/stock', 1), issueKey('example/stock', 11));
  assert.equal(issueKey('Example/Stock', 1, 'a'), issueKey('example/stock', 1, 'a'));
  const keys = [undefined, 'a', 'b'].map((canceled) => issueKey('example/stock', 1, canceled));
  assert.equal(new Set(keys).size, 3);
});
