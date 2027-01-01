import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import type { OpenedStore, PageSlot, ProposalRecord, Store, TaskRecord } from '@sacty/contracts/store';
import type { State } from '@sacty/contracts/task';

import { sampleAttempt, sampleDraft, sampleProposal, sampleTask } from './support.js';

const created = { kind: 'created', detail: '品名🌱' };

/** What every database has to do. Needs an empty journal and leaves its tasks behind. */
export async function checkJournal(t: TestContext, open: () => Promise<OpenedStore>): Promise<void> {
  const a = await open();
  const b = await open();
  const stores = [a, b];
  const source = { name: 'source', data: Buffer.from('注文記録🌸'.repeat(30_000)) };
  let first: TaskRecord;
  let people: ProposalRecord[] = [];

  try {
    await t.test('one claim across controllers, and a stale multi-record update is rolled back', async () => {
      const claim = { kind: 'index', id: 'subscriptions', revision: 0, body: { ids: ['登録1'] } } as const;
      const writes = () => [{ ...claim, body: { ids: [...claim.body.ids] } }];
      const first = await Promise.allSettled(stores.map((s) => s.registers.commit(writes())));
      assert.equal(first.filter((r) => r.status === 'fulfilled').length, 1);
      const got = await a.registers.read('index', claim.id);
      assert.deepEqual(got, { revision: 1, body: claim.body });
      await assert.rejects(
        b.registers.commit([{ kind: 'index', id: 'rollback', revision: 0, body: { ids: [] } }, ...writes()]),
        { code: 'conflict' },
      );
      assert.equal(await a.registers.read('index', 'rollback'), undefined);
      assert.equal(await b.registers.read('rule', claim.id), undefined);
      await a.registers.commit([{ kind: 'index', id: claim.id, revision: 1, body: { ids: ['登録2'] } }]);
      assert.deepEqual(await b.registers.read('index', claim.id), { revision: 2, body: { ids: ['登録2'] } });
    });
    await t.test('one request creates one task, whoever sends it', async () => {
      const body = sampleTask({ base: '発送🌠\0', peers: [sampleAttempt('p1'), sampleAttempt('p2')] });
      const request = { key: 'Case.発送🌠', state: 'running', body } as const;
      const results = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          stores[i % 2].save(sampleDraft(`request-${i}`, request), created, [source]),
        ),
      );
      first = await b.byKey(request.key);
      assert.equal(first.revision, 1);
      assert.deepEqual(first.body, body);
      assert.ok(first.created > 0 && first.created === first.updated);
      for (const result of results) assert.deepEqual(result, first);
      assert.deepEqual(await a.events(first.id), [{ revision: 1, at: first.created, ...created }]);
      await assert.rejects(a.save(sampleDraft('other', { ...request, input_hash: 'different' }), created), {
        code: 'key',
      });
      await assert.rejects(b.byKey('case.発送🌠'), { code: 'not_found' });
      await assert.rejects(b.get('other'), { code: 'not_found' });
    });

    await t.test('the workset counts the attempts and limits only the queue', async () => {
      const waiting = await b.save(sampleDraft('waiting', { key: `manual/${'🌠'.repeat(160)}` }), created);
      await a.save(sampleDraft('later'), created);
      const limited = await a.workset(1);
      assert.deepEqual(
        { ...limited, queued: limited.queued.length },
        { active: [first.id], queued: 1, used: 3 },
      );
      assert.deepEqual((await a.workset(9)).queued.sort(), ['later', 'waiting']);
      const other = { name: 'source', data: Buffer.from('other') };
      const done = await a.save({ ...waiting, state: 'delivered' }, created, [other]);
      assert.deepEqual(await b.workset(9), { active: [first.id], queued: ['later'], used: 3 });
      assert.deepEqual(await b.workset(9, [first.id]), { active: [], queued: ['later'], used: 0 });
      assert.deepEqual(await b.workset(1, ['later', 'missing']), { active: [first.id], queued: [], used: 3 });

      assert.deepEqual(await b.objectOwners('source'), [first.id, waiting.id].sort());
      assert.equal(await b.objectOwner('source'), [first.id, waiting.id].sort()[0]);
      assert.deepEqual(await b.objectOwners('missing'), []);
      await assert.rejects(b.objectOwner('missing'), { code: 'not_found' });
      const listed = await b.list(9);
      assert.deepEqual(listed.map(({ id }) => id).sort(), [first.id, 'later', 'waiting'].sort());
      assert.deepEqual(
        listed.find(({ id }) => id === done.id),
        done,
      );
      assert.deepEqual(
        await a.revisions(9),
        listed.map(({ id, revision }) => ({ id, revision })),
      );
      assert.equal((await a.list(1)).length, 1);
    });

    await t.test('the tasks that have waited longest come first', async () => {
      const { queued: before } = await a.workset(9);
      // Against the order of the names, so that only the times can explain the result.
      for (const id of ['queue-c', 'queue-b', 'queue-a']) {
        const { updated } = await a.save(sampleDraft(id), created);
        while (Date.now() <= updated) await pause(1);
      }
      const { queued } = await b.workset(before.length + 2);
      assert.deepEqual(queued, [...before, 'queue-c', 'queue-b']);
    });

    await t.test('one of several writers replaces a revision', async () => {
      const decision = { name: 'decision', data: Buffer.from('pass') };
      const results = await Promise.allSettled(
        Array.from({ length: 16 }, (_, i) =>
          stores[i % 2].save({ ...first, state: 'ready' }, { kind: 'accepted', detail: '' }, [decision]),
        ),
      );
      const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
      assert.equal(failures.length, 15);
      for (const failure of failures) assert.equal((failure as { code?: string }).code, 'conflict');
      const current = await b.get(first.id);
      assert.deepEqual([current.revision, current.state, current.created], [2, 'ready', first.created]);
      assert.deepEqual(
        (await a.events(first.id)).map(({ revision, kind }) => [revision, kind]),
        [
          [1, 'created'],
          [2, 'accepted'],
        ],
      );
      first = current;
    });

    await t.test('a scan in small parts reaches every task once', async () => {
      const all = await a.list(99);
      const collect = async (state?: State): Promise<string[]> => {
        const found: string[] = [];
        for (let after = ''; ;) {
          const part = await b.scan(after, 2, state);
          const last = part.at(-1);
          if (last === undefined) return found;
          assert.ok(part.length <= 2);
          found.push(...part.map(({ id }) => id));
          after = last.id;
        }
      };
      assert.ok(all.length > 2);
      assert.deepEqual((await collect()).sort(), all.map(({ id }) => id).sort());

      // With a state, the parts are filled with its tasks only, so none of them is an early end.
      const queued = all.filter(({ state }) => state === 'queued').map(({ id }) => id);
      assert.ok(queued.length > 2 && queued.length < all.length);
      assert.deepEqual((await collect('queued')).sort(), queued.sort());
      assert.deepEqual(await b.scan('', 99, 'ready'), [first]);
      assert.deepEqual(await b.scan('', 99, 'publishing'), []);
      assert.deepEqual(
        (await b.scan('', 99)).find(({ id }) => id === first.id),
        first,
      );
    });

    await t.test('the places in the list lead to every task, also while one of them moves', async () => {
      const listed = (await a.list(99)).map(({ id, updated }) => ({ updated, id }));
      assert.deepEqual(await b.positions(99), listed);
      assert.deepEqual(await b.positions(2), listed.slice(0, 2));
      for (const [index, place] of listed.entries()) {
        assert.deepEqual(await b.positions(99, place), listed.slice(index + 1));
      }

      // Somebody saves the task at the end of the first part before the second one is read.
      const [latest, moved] = listed;
      assert.equal(latest.id, first.id);
      while (Date.now() <= latest.updated) await pause(1);
      const { updated } = await a.save(await a.get(moved.id), { kind: 'noted', detail: '' });
      assert.deepEqual(await b.positions(99, moved), listed.slice(2));
      assert.deepEqual(await b.positions(1), [{ updated, id: moved.id }]);
    });

    await t.test('every save of a task counts, whether it creates or replaces', async () => {
      const revisions = (await a.revisions(99)).map(({ revision }) => revision);
      const before = await b.saves();
      assert.equal(
        before,
        revisions.reduce((sum, revision) => sum + revision, 0),
      );
      const counted = await a.save(sampleDraft('counted'), created);
      assert.equal(await b.saves(), before + 1);
      await a.save({ ...counted, state: 'canceled' }, created);
      assert.equal(await b.saves(), before + 2);
    });

    await t.test('a refused object leaves nothing of the change', async () => {
      const objects = [{ name: 'new', data: Buffer.from('no') }, source];
      await assert.rejects(b.save(first, created, objects), { code: 'object_exists' });
      assert.deepEqual(await a.get(first.id), first);
      assert.equal((await a.events(first.id)).length, 2);
      await assert.rejects(a.object(first.id, 'new'), { code: 'not_found' });
      assert.deepEqual(Buffer.from(await a.object(first.id, 'source')), source.data);
    });

    await t.test('a parent and its members are atomic, idempotent, and only one row is visible', async () => {
      const family = (id: string, last: string) => {
        const members = ['one-' + id, last].map((child) => ({
          id: child,
          base: 'c0ffee',
          role: 'change' as const,
          target: child,
        }));
        const children = members.map((m) => ({
          draft: sampleDraft(m.id, {
            key: 'member/' + id + '/' + m.id,
            body: sampleTask({ id: m.id, member: { parent: id, role: m.role } }),
          }),
          event: created,
          objects: [source],
        }));
        const root = {
          draft: sampleDraft(id, {
            body: sampleTask({ id, state: 'coordinating', bundle: { members, combinations: {}, results: [] } }),
            state: 'coordinating',
          }),
          event: created,
        };
        return { root, children };
      };
      const { root, children } = family('group', 'two');
      const accepted = await Promise.all(stores.map((store) => store.createFamily!(root, children)));
      assert.deepEqual(accepted[1], accepted[0]);
      assert.equal((await b.get('two')).body.member?.parent, 'group');
      assert.deepEqual(Buffer.from(await a.object('two', 'source')), source.data);
      const visible = (await a.list(100)).map((r) => r.id);
      assert.ok(visible.includes('group'));
      assert.ok(!visible.includes('one-group') && !visible.includes('two'));
      assert.equal(
        (await a.revisions(100)).some((r) => r.id === 'two'),
        false,
      );
      assert.ok((await b.revisions(100, true)).some((r) => r.id === 'two'));
      const collision = family('rollback-group', 'two');
      await assert.rejects(a.createFamily!(collision.root, collision.children), { code: 'conflict' });
      for (const id of ['rollback-group', 'one-rollback-group'])
        await assert.rejects(b.get(id), { code: 'not_found' });
    });

    await t.test(
      'delivery and queue are atomic and exactly one inspector can finish each receipt',
      async () => {
        const tasks = ['7'.repeat(32), '8'.repeat(32)];
        const [left, right] = tasks.map((id) =>
          sampleDraft(id, {
            deferred: {
              kind: 'audit',
              id: id + '@1',
              revision: 0,
              notice: 'enqueue',
              body: { task: id, delivery: { version: 'a'.repeat(64), revision: 1 } },
            },
          }),
        );
        const receipt = left.deferred!;
        assert.equal(receipt.kind, 'audit');
        await a.save(left, created);
        await assert.rejects(b.save({ ...right, deferred: receipt }, created), { code: 'conflict' });
        await assert.rejects(a.get(right.id), { code: 'not_found' });
        await b.save(right, created);
        const one = await a.registers.pending!(1);
        const two = await b.registers.pending!(1, one[0].cursor);
        assert.deepEqual(
          [...one, ...two].map((item) => item.id).sort(),
          tasks.map((id) => id + '@1'),
        );
        assert.deepEqual(await b.registers.pending!(1, two[0].cursor), []);
        const written = await Promise.allSettled(
          stores.map((db) => db.registers.commit([{ ...receipt, revision: 1, notice: 'finish' }])),
        );
        assert.equal(written.filter((r) => r.status === 'fulfilled').length, 1);
        assert.deepEqual(
          (await a.registers.pending!(2)).map((item) => item.id),
          [right.id + '@1'],
        );
        assert.equal((await b.registers.read('audit', receipt.id))?.revision, 2);
        const again = right.deferred!;
        assert.equal(again.kind, 'audit');
        await b.registers.commit([{ ...again, revision: 1, notice: 'finish' }]);
        assert.deepEqual(await a.registers.pending!(1), []);
      },
    );
    await t.test('a page slot changes only together with its task', () => checkPages(a, b));

    await t.test('everybody who confirms a change is recorded once', async () => {
      people = await checkProposals(a, b);
    });
  } finally {
    await Promise.all(stores.map((store) => store.close()));
  }

  await t.test('a restart continues with the same journal', async () => {
    const again = await open();
    try {
      assert.deepEqual(await again.get(first.id), first);
      assert.deepEqual(Buffer.from(await again.object(first.id, 'source')), source.data);
      assert.equal((await again.save({ ...first, state: 'approved' }, created)).revision, 3);

      const [{ reference }] = people;
      await again.proposalRecords.keep({ ...people[0], at: 9_000 });
      assert.deepEqual(await again.proposalRecords.find([reference]), people);
    } finally {
      await again.close();
    }
  });
}

/** Returns what is kept of one change, for a comparison after a restart. */
async function checkProposals(a: OpenedStore, b: OpenedStore): Promise<ProposalRecord[]> {
  const tasks = await a.revisions(99);
  const reference = 'a'.repeat(24);
  const { proposalRecords: records } = b;
  assert.deepEqual(await records.find([]), []);
  assert.deepEqual(await records.find([reference]), []);

  // Two hosts, three people, and each of them repeats the request.
  const sent = Array.from({ length: 12 }, (_, i) => sampleProposal(reference, `user-${i % 3}`, 100 + i));
  await Promise.all(sent.map((record, i) => [a, b][i % 2].proposalRecords.keep(record)));
  const kept = await records.find([reference]);
  assert.deepEqual(kept.map(({ by }) => by.id).sort(), ['user-0', 'user-1', 'user-2']);
  for (const record of kept) {
    assert.deepEqual(
      record,
      sent.find(({ at }) => at === record.at),
    );
  }

  // The first record of a person stays, also if a host whose clock is behind sends another one.
  for (const at of [1, 9_000]) await a.proposalRecords.keep({ ...kept[0], reason: '別の理由', at });
  assert.deepEqual(await records.find([reference]), kept);

  // The same id from another source is another person, and the earliest one comes first.
  const { by } = kept[0];
  const local = { ...kept[0], by: { ...by, source: 'local' }, at: 50 };
  await a.proposalRecords.keep(local);
  assert.deepEqual(await records.find([reference, reference, 'missing']), [local, ...kept]);

  const other = sampleProposal('b'.repeat(24), 'user-0', 60);
  await b.proposalRecords.keep(other);
  assert.deepEqual(await a.proposalRecords.find([other.reference]), [other]);
  assert.deepEqual(await a.proposalRecords.find([reference, other.reference]), [local, other, ...kept]);
  assert.deepEqual(await a.revisions(99), tasks);
  return [local, ...kept];
}

async function checkPages(a: Store, b: Store): Promise<void> {
  const key = 'c'.repeat(64);
  const event = { kind: 'publishing', detail: '' };
  const one = await a.save(sampleDraft('page-1', { state: 'delivered' }), created);
  const two = await a.save(sampleDraft('page-2', { state: 'delivered' }), created);
  assert.equal(await a.page(key), undefined);

  const claim: PageSlot = { key, revision: 0, body: { project: '案内', pending: 'p1' } };
  const saved = await a.save(one, event, [], claim);
  await assert.rejects(b.save(two, event, [], claim), { code: 'conflict' });
  const old = await b.page(key);
  assert.deepEqual(old, { ...claim, revision: 1 });

  const body = { project: '案内' };
  await a.save(saved, event, [], { key, revision: 1, body });
  await assert.rejects(b.save(two, event, [], old), { code: 'conflict' });
  assert.equal((await a.events(two.id)).length, 1);
  assert.equal((await b.get(two.id)).revision, 1);

  // The slot is current, but the task is not.
  const current: PageSlot = { key, revision: 2, body };
  await assert.rejects(a.save(one, event, [], { ...current, body: { project: '別' } }), { code: 'conflict' });
  assert.deepEqual(await b.page(key), current);
}
