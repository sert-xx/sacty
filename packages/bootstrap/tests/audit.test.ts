import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request } from '@sacty/contracts/job';
import { createPlace, createWorker, input, openWith, visitor, workerSettings } from './worker-support.js';

const active = workerSettings.replace('orchestration: false', 'orchestration: true');
async function example(t: TestContext) {
  const { paths } = await createPlace(t, active);
  const worker = createWorker();
  const queries: Request[] = [];
  worker.stock = '0\n';
  worker.answer = (job) => {
    if (job.stage === 'respond') {
      queries.push(job);
      return {
        response: {
          reason: '同じ条件を照合していない可能性があります。',
          answer: '元の例と修正例を続けて試してください。',
          evidence: [],
          assumptions: [],
          unknowns: ['原因の特定はできません'],
        },
      };
    }
  };
  const open = () => openWith(paths, worker.backend);
  const app = await open();
  const { service } = app;
  const { id } = await service.create(input, 'request', visitor);
  await service.work(true, t.signal);
  const { task } = await service.detail(id);
  assert.equal(task.state, 'ready', task.problem?.message);
  assert.equal(await service.audit(id), undefined);
  const approved = await service.act(id, { kind: 'accept', revision: task.revision }, visitor);
  return { id, approved, queries, open, app, worker, paths };
}

test(
  'a delivery survives a stop, is checked without a model, and remains unchanged after a linked incident',
  { timeout: 30000 },
  async (t) => {
    const { id, approved, queries, open, app } = await example(t);
    assert.equal(approved.delivery?.revision, approved.revision);
    assert.equal((await app.service.audit(id))?.scan, undefined);
    await app.close();
    const { service, close } = await open();
    t.after(close);
    await service.work(true, t.signal);
    const checked = await service.audit(id);
    assert.ok(checked?.current);
    assert.deepEqual(checked.scan?.findings, []);
    assert.deepEqual(checked.scan?.gaps, []);
    assert.ok(checked.scan?.evidence.some((x) => x.ref === 'decision-1'));
    assert.equal(queries.length, 0);
    const { task: before, cost } = await service.detail(id);
    assert.equal(before.revision, approved.revision);
    const submit = {
      kind: 'report' as const,
      delivery: approved.revision,
      revision: checked.revision,
      note: '非公開の再現条件',
      ref: 'decision-1',
    };
    const reported = await service.assess(id, submit, visitor);
    assert.equal(reported.advice?.state, 'waiting');
    assert.equal(reported.reports?.[0].by.id, visitor.id);
    await assert.rejects(service.assess(id, submit, visitor), { code: 'conflict' });
    await service.work(true, t.signal);
    const done = await service.audit(id);
    assert.equal(done?.advice?.state, 'received', JSON.stringify(done));
    assert.equal(done.advice.improvement, '元の例と修正例を続けて試してください。');
    assert.equal(queries.length, 1);
    assert.equal(queries[0].input.notes_only, true);
    assert.deepEqual(queries[0].files, {});
    assert.doesNotMatch(queries[0].input.request, /非公開の再現条件|在庫/);
    const decision = await service.assess(
      id,
      {
        kind: 'assess',
        delivery: approved.revision,
        revision: done.revision,
        choice: 'keep',
        reason: '画面表示の条件を記録',
      },
      visitor,
    );
    assert.equal(decision.assessments?.at(-1)?.choice, 'keep');
    await service.work(true, t.signal);
    assert.equal(queries.length, 1);
    assert.equal((await service.list(10)).length, 1);
    const after = await service.detail(id);
    assert.deepEqual(after.task, before);
    assert.deepEqual(after.cost, cost);
    assert.match(await service.patch(id, true), /^\+0$/m);
  },
);

const limit = { timeout: 30000 };
function incident(delivery: number, revision = 1) {
  return { kind: 'report' as const, delivery, revision, note: '表示結果を確認' };
}
test(
  'two clients compete for one receipt, and resuming a submitted analysis does not submit it twice',
  limit,
  async (t) => {
    const { id, approved, queries, open, app, worker } = await example(t);
    const another = await open();
    const results = await Promise.allSettled(
      [app, another].map((client) => client.service.assess(id, incident(approved.revision), visitor)),
    );
    await another.close();
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(results));
    const stop = new AbortController();
    const answer = worker.answer;
    worker.answer = (job) => {
      if (job.stage === 'respond') stop.abort();
      return answer?.(job);
    };
    await assert.rejects(app.service.work(true, stop.signal), { name: 'AbortError' });
    await app.close();
    assert.equal(queries.length, 1);
    const { service, close } = await open();
    t.after(close);
    await service.work(true, t.signal);
    const audit = await service.audit(id);
    assert.equal(audit?.advice?.state, 'received');
    assert.equal(audit.reports?.length, 1);
    assert.equal(queries.length, 1);
    assert.equal((await service.get(id)).revision, approved.revision);
  },
);

test(
  'an unavailable worker does not prevent delivery, and retry after restoring the setting is explicit',
  limit,
  async (t) => {
    const { id, approved, queries, open, app, paths } = await example(t);
    await app.service.assess(id, incident(approved.revision), visitor);
    await app.close();
    await writeFile(paths.config, active.replace('  shop:', '  other:'));
    const off = await open();
    await off.service.work(true, t.signal);
    const failed = await off.service.audit(id);
    assert.equal(failed?.advice?.state, 'unavailable', JSON.stringify(failed));
    assert.equal((await off.service.get(id)).state, 'approved');
    await off.close();
    await writeFile(paths.config, active);
    const { service, close } = await open();
    t.after(close);
    await service.work(true, t.signal);
    assert.equal(queries.length, 0);
    await service.assess(
      id,
      { kind: 'retry', delivery: approved.revision, revision: failed.revision },
      visitor,
    );
    await service.work(true, t.signal);
    const done = await service.audit(id);
    assert.equal(done?.advice?.state, 'received');
    assert.deepEqual(
      done.prior?.map((p) => p.state),
      ['unavailable'],
    );
    assert.equal(queries.length, 1);
    await assert.rejects(
      service.assess(id, { kind: 'retry', delivery: approved.revision, revision: done.revision }, visitor),
      { code: 'action' },
    );
  },
);

test(
  'a report arriving after a decision is never silently included in prior analysis or charged again',
  limit,
  async (t) => {
    const {
      id,
      approved,
      queries,
      app: { service, close },
    } = await example(t);
    t.after(close);
    const delivery = approved.revision;
    await assert.rejects(service.audit(id, delivery + 1), { code: 'not_found' });
    await assert.rejects(service.assess(id, { ...incident(delivery), task: '2'.repeat(32) }, visitor), {
      code: 'invalid',
    });
    await service.assess(id, incident(delivery), visitor);
    await service.work(true, t.signal);
    const first = await service.audit(id);
    assert.ok(first?.advice);
    const decision = await service.assess(
      id,
      { kind: 'assess', revision: first.revision, delivery, choice: 'dismiss', reason: '対象外です' },
      visitor,
    );
    const second = await service.assess(id, incident(delivery, decision.revision), visitor);
    assert.equal(second.assessments?.at(-1)?.reports, 1);
    assert.equal(second.reports?.length, 2);
    assert.equal(second.advice?.reportCount, 1);
    await service.work(true, t.signal);
    assert.equal(queries.length, 1);
    await service.assess(id, { kind: 'retry', revision: second.revision, delivery }, visitor);
    await service.work(true, t.signal);
    const done = await service.audit(id);
    assert.equal(done?.advice?.reportCount, 2);
    assert.equal(done.advice.attempt, 2);
    assert.deepEqual(done.prior, [first.advice]);
    assert.equal(queries.length, 2);
    assert.deepEqual(done.advice.limits, ['原因の特定はできません']);
    assert.equal((await service.list(10)).length, 1);
  },
);

test('recovery keeps an answer that was accepted before cleanup failed', limit, async (t) => {
  const {
    app: { service, close },
    worker,
    approved,
    id,
    queries,
  } = await example(t);
  t.after(close);
  await service.assess(id, incident(approved.revision), visitor);
  const remove = worker.backend.remove.bind(worker.backend);
  worker.backend.remove = async () => {
    throw new Error('removal temporarily failed');
  };
  await service.work(true, t.signal);
  const pending = await service.audit(id);
  assert.equal(pending?.advice?.state, 'cleanup', JSON.stringify(pending));
  assert.equal(queries.length, 1);
  worker.backend.remove = remove;
  await service.assess(
    id,
    { kind: 'cleanup', delivery: approved.revision, revision: pending.revision },
    visitor,
  );
  await service.work(true, t.signal);
  const done = await service.audit(id);
  assert.equal(done?.advice?.state, 'received', JSON.stringify(done));
  assert.equal(done.advice.release?.by.id, visitor.id);
  assert.equal(done.advice.attempt, 1);
  assert.equal(queries.length, 1);
  assert.equal((await service.get(id)).revision, approved.revision);
});

test('an inspection with no registered checks still has its own receipt at intake', limit, async (t) => {
  const {
    app: { service, close },
  } = await example(t);
  t.after(close);
  const empty = await service.create({ ...input, mode: 'inspect', criteria: [] }, 'empty', visitor);
  assert.equal(empty.state, 'delivered', JSON.stringify(empty.problem));
  assert.equal(empty.delivery?.revision, 1);
  await service.work(true, t.signal);
  const audit = await service.audit(empty.id);
  assert.ok(audit?.scan);
  assert.deepEqual(audit.scan.findings, []);
  assert.equal(audit.advice, undefined);
});

test(
  'a revision can start before the sweep without losing, mixing or rechecking the two versions',
  limit,
  async (t) => {
    const {
      app: { service, close },
      worker,
      approved,
      id,
      queries,
    } = await example(t);
    t.after(close);
    worker.stock = '在庫なし\n';
    await service.act(
      id,
      { kind: 'revise', revision: approved.revision, note: '残数が0なら在庫なしと表示' },
      visitor,
    );
    await service.work(true, t.signal);
    const ready = await service.get(id);
    assert.equal(ready.state, 'ready', JSON.stringify(ready.problem));
    const second = await service.act(id, { kind: 'accept', revision: ready.revision }, visitor);
    await service.work(true, t.signal);
    const previous = await service.audit(id, approved.revision);
    const current = await service.audit(id);
    assert.equal(previous?.current, false);
    assert.equal(current?.current, true);
    assert.equal(current.delivery.previous, previous.delivery.revision);
    assert.equal(current.delivery.digest, second.candidate?.digest);
    assert.equal(previous.delivery.digest, approved.candidate?.digest);
    assert.notEqual(current.delivery.digest, previous.delivery.digest);
    assert.deepEqual(previous.scan?.gaps, []);
    assert.deepEqual(previous.scan?.findings, []);
    assert.deepEqual(
      previous.scan?.evidence.map((e) => e.digest),
      [approved.candidate?.digest, approved.candidate?.digest, approved.candidate?.digest],
    );
    assert.equal('anchor' in previous, false);
    assert.deepEqual(current.scan?.gaps, []);
    const laterRef = current.scan?.evidence.find((e) => e.ref?.startsWith('decision-'))?.ref;
    assert.ok(laterRef && laterRef !== 'decision-1');
    await assert.rejects(
      service.assess(id, { ...incident(approved.revision, previous.revision), ref: laterRef }, visitor),
      { code: 'invalid' },
    );
    const linked = await service.assess(
      id,
      { ...incident(approved.revision, previous.revision), ref: 'decision-1' },
      visitor,
    );
    assert.equal(linked.advice, undefined);
    assert.deepEqual(await service.audit(id), current);
    assert.equal(queries.length, 0);
  },
);
