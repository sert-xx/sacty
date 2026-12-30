import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import type { PageSlot, Store, TaskRecord } from '@sacty/contracts/store';

import { sampleAttempt, sampleDraft, sampleTask } from './support.js';

const created = { kind: 'created', detail: '品名🌱' };

/** What every database has to do. Needs an empty journal and leaves its tasks behind. */
export async function checkJournal(t: TestContext, open: () => Promise<Store>): Promise<void> {
  const a = await open();
  const b = await open();
  const stores = [a, b];
  const source = { name: 'source', data: Buffer.from('注文記録🌸'.repeat(30_000)) };
  let first: TaskRecord;

  try {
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

    await t.test('a refused object leaves nothing of the change', async () => {
      const objects = [{ name: 'new', data: Buffer.from('no') }, source];
      await assert.rejects(b.save(first, created, objects), { code: 'object_exists' });
      assert.deepEqual(await a.get(first.id), first);
      assert.equal((await a.events(first.id)).length, 2);
      await assert.rejects(a.object(first.id, 'new'), { code: 'not_found' });
      assert.deepEqual(Buffer.from(await a.object(first.id, 'source')), source.data);
    });

    await t.test('a page slot changes only together with its task', () => checkPages(a, b));
  } finally {
    await Promise.all(stores.map((store) => store.close()));
  }

  await t.test('a restart continues with the same journal', async () => {
    const again = await open();
    try {
      assert.deepEqual(await again.get(first.id), first);
      assert.deepEqual(Buffer.from(await again.object(first.id, 'source')), source.data);
      assert.equal((await again.save({ ...first, state: 'approved' }, created)).revision, 3);
    } finally {
      await again.close();
    }
  });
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
