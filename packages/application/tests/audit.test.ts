import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Audit } from '@sacty/contracts/audit';
import { StoreError, type Registers, type RegisterBook, type RegisterWrite } from '@sacty/contracts/store';
import { anchor, auditKey, deliveryOf } from '@sacty/domain/audit/delivery';
import { inspectDelivery } from '@sacty/domain/audit/inspect';
import { scanDelivery } from '../src/audit/scan.js';
import { auditQueue } from '../src/audit/queue.js';
import { analysisInput } from '../src/audit/analysis.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask } from './support.js';

const task = { ...newTask({ state: 'approved' }), created: 1, updated: 2, revision: 11 };
const delivery = deliveryOf(task, 11);
const key = auditKey(task.id, 11);
const receipt: Audit = { task: task.id, delivery };
const signal = new AbortController().signal;
const fail = async () => assert.fail('unexpected execution');
const event = { kind: 'created', detail: '' };

function readers(registers: RegisterBook) {
  const tasks = openTasks(memoryStore());
  return { tasks, store: { registers }, now: () => 20, settings: fail };
}

test('a full page of unreadable receipts cannot loop or starve the next receipt', async () => {
  let attempts = 0;
  const registers: RegisterBook = {
    pending: async (limit, after) =>
      after ? [] : Array.from({ length: limit }, (_, i) => ({ id: key, cursor: String(i) })),
    read: async () => {
      attempts++;
      throw new StoreError('damaged');
    },
    commit: fail,
  };
  const sweep = auditQueue(readers(registers));
  assert.equal(await sweep(signal), true);
  assert.equal(await sweep(signal), false);
  assert.equal(attempts, 8);
  const unavailable = auditQueue(
    readers({
      ...registers,
      pending: async () => {
        throw new StoreError('database');
      },
    }),
  );
  assert.equal(await unavailable(signal), false);
  await assert.rejects(unavailable(AbortSignal.abort()), { name: 'AbortError' });
});

test('a busy sweep checks one delivery but never starts analysis or blocks other work', async () => {
  const writes: RegisterWrite[] = [];
  const record = {
    ...receipt,
    reports: [{ task: task.id, at: 10, by: task.created_by!, note: 'not for the model' }],
  };
  const deps = readers({
    pending: async (limit) => {
      assert.equal(limit, 1);
      return [{ id: key, cursor: 'x' }];
    },
    read: async <K extends keyof Registers>() => ({ revision: 1, body: record as Registers[K] }),
    commit: async (batch) => {
      writes.push(...batch);
    },
  });
  deps.tasks.get = async () => ({ key, input_hash: 'h', task: { ...task, delivery } });
  deps.tasks.find = fail;
  const sweep = auditQueue(deps);
  assert.equal(await sweep(signal, false), false);
  const item = writes[0];
  assert.ok(item?.kind === 'audit');
  assert.equal(item.notice, undefined);
  assert.equal(item.body.advice?.state, 'waiting');
  assert.equal(item.body.scan?.at, 20);
  assert.equal(writes.length, 1);
});

test('a second publication cannot rewrite the digest a person accepted', async () => {
  const registers: RegisterBook = { pending: async () => [], read: fail, commit: fail };
  const store = memoryStore();
  const tasks = openTasks({ ...store, registers });
  const candidate = { digest: 'accepted', id: 'a', summary: 'private', added: 1, deleted: 1, paths: ['src'] };
  const first = await tasks.create(
    { key, input_hash: 'h' },
    newTask({ state: 'ready', github: 'example/shop', candidate }),
    { event },
  );
  const approve = await tasks.save(first, { ...first.task, state: 'approved' }, { event });
  const attempt = await tasks.save(approve, { ...approve.task, state: 'publishing' }, { event });
  const refused = await tasks.save(attempt, { ...attempt.task, state: 'approved' }, { event });
  assert.deepEqual(refused.task.release_basis, approve.task.release_basis);
  const pending = await tasks.save(refused, { ...refused.task, state: 'publishing' }, { event });
  const other = { ...candidate, digest: 'other' };
  const { task: sent } = await tasks.save(
    pending,
    { ...pending.task, candidate: other, state: 'published', pr_head: 'b', pr_status: 'open' },
    { event },
  );
  assert.equal(sent.release_basis?.digest, 'accepted');
  assert.equal(sent.release_basis.revision, approve.task.revision);
  assert.equal(sent.delivery?.digest, 'other');
  assert.ok(inspectDelivery(sent, sent.delivery, [], 20).findings.some((f) => f.code === 'changed'));
});

test('large bundles keep their distinct references, leave private data behind and prioritize a late report', () => {
  const scan = {
    at: 20,
    evidence: [],
    gaps: [],
    findings: Array.from({ length: 15 }, (_, i) => ({
      task: 'private-' + (i % 2),
      ref: 'decision-' + (i + 1),
      code: 'unanswered' as const,
    })),
  };
  const prompt = analysisInput({
    ...receipt,
    scan,
    reports: [{ at: 100, by: task.created_by!, task: 'private-1', note: 'do not repeat' }],
  });
  assert.doesNotMatch(prompt, /private-|do not repeat|user-1/);
  assert.match(prompt, /利用者.*1 件/);
  assert.match(prompt, /対象 1.*decision-1/);
  assert.match(prompt, /対象 2.*decision-2/);
  assert.match(prompt, /ほか 5 件/);
});

test('a completed output added without a running stage still gets a new receipt exactly once', async () => {
  const tasks = openTasks({
    ...memoryStore(),
    registers: { pending: async () => [], read: fail, commit: fail },
  });
  const first = await tasks.create({ key, input_hash: 'initial' }, newTask({ state: 'delivered' }), { event });
  assert.equal(first.task.delivery?.revision, 1);
  const changed = await tasks.save(
    first,
    { ...first.task, outputs: [{ ref: 'task@2', kind: 'research', title: '調査結果', digest: 'next' }] },
    { event },
  );
  assert.equal(changed.task.delivery?.revision, 2);
  assert.equal(changed.task.delivery.previous, 1);
  const extra = await tasks.save(changed, { ...changed.task }, { event });
  assert.deepEqual(extra.task.delivery, changed.task.delivery);
});

test('a merged foreign revision is recorded once even when a blocked repair is later retried', async () => {
  const tasks = openTasks({
    ...memoryStore(),
    registers: { pending: async () => [], read: fail, commit: fail },
  });
  const first = await tasks.create(
    { key, input_hash: 'initial' },
    newTask({
      state: 'blocked',
      github: 'example/shop',
      pr_first: true,
      pr_previous: 'a',
      candidate: { digest: 'unfinished', id: 'c', summary: 'draft', added: 1, deleted: 0, paths: ['src'] },
    }),
    { event },
  );
  const observed = await tasks.save(first, { ...first.task, foreign_merge: 'b' }, { event });
  assert.equal(observed.task.delivery?.head, 'b');
  const original = observed.task;
  const receipt = { task: original.id, delivery: original.delivery!, anchor: anchor(original) };
  const deps = { tasks, now: () => 100 };
  const firstScan = await scanDelivery(deps, original, receipt, signal);
  assert.ok(firstScan.findings.some((f) => f.code === 'unchecked'));
  const sent = { candidate_id: 'c', digest: 'unfinished' };
  const retry = await tasks.save(
    observed,
    {
      ...original,
      state: 'queued',
      checked: 'unfinished',
      checks: [{ command: ['node', 'test.js'], duration_ms: 1, truncated: false, output: '', exit: 0 }],
      verifications: [{ ...sent, id: 'later', revision: 5, count: 1 }],
      sent_back: [
        { ...sent, revision: 3 },
        { ...sent, revision: 4 },
      ],
    },
    { event },
  );
  assert.deepEqual(await scanDelivery(deps, retry.task, receipt, signal), firstScan);
  const next = await tasks.save(
    retry,
    { ...retry.task, candidate: { ...retry.task.candidate!, digest: 'new', id: 'd' } },
    { event },
  );
  assert.deepEqual(next.task.delivery, observed.task.delivery);
});

test('a later report can be checked against reused verification without disclosing its contents', () => {
  const prompt = analysisInput({
    ...receipt,
    reports: [{ at: 202, by: task.created_by!, task: task.id, note: 'private incident' }],
    scan: {
      at: 12,
      gaps: [],
      findings: [],
      evidence: [{ task: task.id, ref: 'check-4-1', digest: 'private hash', prior_check: true }],
    },
  });
  assert.match(prompt, /check-4-1（同じ差分の前回納品以前の記録）/);
  assert.match(prompt, /不備と断定せず/);
  assert.doesNotMatch(prompt, /private|user-1/);
});
