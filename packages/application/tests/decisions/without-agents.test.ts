import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';

import { createWorld, stock } from './support.js';

/** What an operator leaves after removing the only AI, or after giving it another login. */
const withdrawals: Record<string, (config: Config) => void> = {
  connection: (config) => Object.assign(config, { providers: {}, agents: {} }),
  login: (config) => (config.providers = { codex: { auth: { mode: 'api-key', secret: 'other-ref' } } }),
};

test('a verified version is approved, published and reconciled without an AI', async () => {
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    const world = createWorld();
    const ready = await world.judged();
    withdraw(world.config);
    const approved = await world.act(ready, { kind: 'accept' });
    assert.equal(approved.state, 'approved', name);
    assert.equal((await world.act(approved, { kind: 'publish' })).state, 'published', name);

    const other = createWorld();
    const open = await other.judged({ state: 'publishing', action_at: 0 });
    withdraw(other.config);
    assert.equal((await other.act(open, { kind: 'reconcile' })).state, 'published', name);
  }
});

test('whatever leads to an AI waits for its connection', async () => {
  for (const withdraw of Object.values(withdrawals)) {
    const world = createWorld();
    const task = await world.judged();
    withdraw(world.config);
    for (const action of [
      { kind: 'revise', note: '単位も表示する' },
      { kind: 'amend', criterion: '単位を表示する' },
      { kind: 'replan', note: '作業を分ける' },
    ] as const) {
      await assert.rejects(world.act(task, action), { code: 'scope' }, action.kind);
    }
    assert.deepEqual((await world.tasks.get(task.id)).task, task);
  }
});

test('without an AI, every other permission still has to stand', async () => {
  const reductions: Record<string, (config: Config) => void> = {
    project: (config) => (config.projects = {}),
    branch: (config) => (config.projects = { stock: { ...stock, branch: 'release' } }),
    check: (config) => (config.projects = { stock: { ...stock, checks: [] } }),
    context: (config) => (config.contexts = {}),
    backend: (config) => (config.backends = {}),
  };
  for (const [name, reduce] of Object.entries(reductions)) {
    for (const [state, kind] of [
      ['ready', 'accept'],
      ['approved', 'publish'],
    ] as const) {
      const world = createWorld();
      const task = await world.judged({ state });
      withdrawals.connection(world.config);
      reduce(world.config);
      await assert.rejects(world.act(task, { kind }), { code: 'scope' }, `${name} ${kind}`);
      assert.equal(world.releases.length, 0);
    }
  }
});
