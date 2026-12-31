import assert from 'node:assert/strict';
import test from 'node:test';

import { createService } from '../src/factory.js';
import type { Ports } from '../src/ports.js';
import { createWorld, unused } from './engine/step-support.js';
import { reviewer } from './support.js';

function refuse(): never {
  throw new Error('この試験では使いません');
}

test('every part works on the same journal, and only the engine takes its lease', async () => {
  const world = createWorld();
  const ports: Ports = {
    ...world.deps,
    sources: { resolve: unused, capture: unused, survey: unused },
    contexts: { layers: refuse, load: unused, files: unused, edit: unused, propose: unused },
    compareDecisions: refuse,
    github: { issue: unused, publish: unused },
    pages: {
      destination: refuse,
      pageId: refuse,
      prepare: refuse,
      apply: unused,
      reconcile: unused,
      confirmUnwritten: unused,
    },
  };
  const service = createService(ports);
  const task = await world.keep({ state: 'paused' });

  assert.deepEqual(await service.get(task.id), task);
  const canceled = await service.act(task.id, { kind: 'cancel', revision: task.revision }, reviewer);
  assert.equal(canceled.state, 'canceled');
  assert.deepEqual(canceled.acts, [{ revision: 2, by: reviewer }]);
  assert.equal(world.leases(), 0);

  await service.step(task.id);
  assert.equal(world.leases(), 1);
  assert.deepEqual(await world.current(), canceled);
});
