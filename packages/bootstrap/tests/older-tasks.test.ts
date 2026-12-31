import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import type { TaskDraft } from '@sacty/contracts/store';
import type { State, Task } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { openService } from '../src/start.js';
import { settings, tempDir } from './support.js';

const event = { kind: 'created', detail: '' };

function draft(id: string, state: State): TaskDraft {
  const body: Task = {
    id,
    revision: 0,
    created: 0,
    updated: 0,
    input: {
      project: 'shop',
      title: `依頼 ${id}`,
      request: '',
      mode: 'ask',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state,
    stage: 'respond',
    base: 'c0ffee',
    excluded: 0,
    context_digest: 'd1',
    branch: 'main',
    demo: false,
    agent_names: {},
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  };
  return { id, key: id, input_hash: id, state, revision: 0, body };
}

test('a proposal behind the end of the list is found, and comes to the front once it changes', async (t) => {
  const dir = await tempDir(t);
  const paths = { config: join(dir, 'sacty-v2.yaml'), state: join(dir, 'state') };
  await writeFile(paths.config, settings);
  const store = await openStore({ driver: 'sqlite', directory: paths.state });
  t.after(() => store.close());
  for (const [number, state] of (['proposal', 'delivered', 'canceled', 'delivered'] as const).entries()) {
    await store.save(draft(`task-${number}`, state), event);
  }
  const { service, close } = await openService(paths);
  t.after(close);

  const [newest] = await service.rows(1);
  assert.equal(newest.id, 'task-3');
  const all = await service.olderRows(newest, undefined);
  assert.deepEqual(
    all.rows.map(({ id }) => id),
    ['task-2', 'task-1', 'task-0'],
  );
  const waiting = await service.olderRows(newest, 'attention');
  assert.deepEqual(
    waiting.rows.map((row) => ('title' in row ? [row.id, row.standing] : [])),
    [['task-0', { group: 'attention', code: 'proposal' }]],
  );
  assert.deepEqual([all.next, waiting.next], [undefined, undefined]);

  // Whoever polls the list sees the change without reading the older tasks again.
  while (Date.now() <= newest.updated) await pause(1);
  await store.save(await store.get('task-0'), event);
  assert.equal((await service.rows(1))[0].id, 'task-0');
  assert.deepEqual(await service.olderRows(newest, 'attention'), { rows: [] });
});
