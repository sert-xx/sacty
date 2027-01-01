import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Action, AttemptRecord, Task } from '@sacty/contracts/task';

import { createWorld, draftUrl } from './support.js';

const unavailable = { code: 'providers_unavailable', message: '' };

function row(id: string, provider: ProviderName, changes: Partial<AttemptRecord> = {}): AttemptRecord {
  return {
    id,
    revision: 1,
    stage: 'implement',
    digest: 'd1',
    agent: { provider, auth: 'subscription' },
    started: 0,
    usage: { status: 'undetailed' },
    ...changes,
  };
}

test('every decision that hands the work back lets the providers be tried again', async () => {
  const blocked: Partial<Task> = { state: 'blocked', stage: 'implement', problem: unavailable };
  const cases: [Partial<Task>, Omit<Action, 'revision'>, boolean][] = [
    [blocked, { kind: 'retry' }, true],
    [blocked, { kind: 'revise', note: '単位も表示する' }, true],
    [blocked, { kind: 'replan', note: '作業を分ける' }, true],
    [{ state: 'paused', stage: 'implement' }, { kind: 'resume' }, true],
    [{ state: 'queued', stage: 'implement' }, { kind: 'pause' }, false],
    [blocked, { kind: 'cancel' }, false],
  ];
  for (const [changes, action, renews] of cases) {
    const world = createWorld();
    const attempts = [row('a', 'codex', { code: 'provider_quota' })];
    const next = await world.act(await world.keep({ ...changes, attempts }), action);
    // The revision that stores the decision, so that only later failures count.
    assert.equal(next.renewed, renews ? next.revision : undefined, action.kind);
    assert.deepEqual(next.attempts, attempts, action.kind);

    const earlier = createWorld();
    const plain = await earlier.act(await earlier.keep(changes), action);
    assert.equal(plain.renewed, undefined, action.kind);
  }
});

test('a publication names the provider that made the version, also when it is reconciled', async () => {
  const cases: [AttemptRecord[] | undefined, ProviderName | undefined][] = [
    [undefined, 'codex'],
    [[row('first', 'codex', { code: 'provider_quota' }), row('edit', 'claude')], 'claude'],
    [[row('edit', 'codex'), row('decide', 'claude', { stage: 'decide' })], 'codex'],
    [[row('other', 'codex')], undefined],
  ];
  for (const [attempts, expected] of cases) {
    const world = createWorld();
    const task = await world.judged({ state: 'approved', attempts });
    world.outside.publish = async () => {
      throw new Error('synthetic');
    };
    await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external' });
    world.outside.publish = async () => draftUrl;
    const { task: open } = await world.tasks.get(task.id);
    assert.equal((await world.act(open, { kind: 'reconcile' })).state, 'published');
    assert.deepEqual(
      world.releases.map(({ author }) => author),
      [expected, expected],
    );
  }
});
