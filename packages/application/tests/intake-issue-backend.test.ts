import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { NewInput } from '@sacty/contracts/task';

import { createIntake } from '../src/intake.js';
import { issueKey, openTasks } from '../src/tasks.js';
import { memoryStore, newTask, requester } from './support.js';

const config = { projects: { tools: { github: 'example/tools' } } } as unknown as Config;

test('another backend alone leads to the task of an issue and changes nothing in it', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  // An issue that is already known needs neither Git nor GitHub.
  const deps = { tasks, settings: async () => ({ config, revision: 0 }) };
  const intake = createIntake(deps as unknown as Parameters<typeof createIntake>[0]);

  const key = issueKey('example/tools', 3);
  const draft = newTask({ stage: 'implement' });
  const input = { ...draft.input, project: 'tools', issue: 3, environment: 'web', backend: 'local' };
  const event = { kind: 'created', detail: '' };
  const { task } = await tasks.create({ key, input_hash: digest(key) }, { ...draft, input }, { event });

  const again: NewInput = { project: 'tools', issue: 3, mode: 'quick', criteria: ['0 を表示する'] };
  const found = await intake.create({ ...again, backend: 'cluster' }, 'key', requester);
  assert.deepEqual(found, task);
  assert.equal(found.input.backend, 'local');
  assert.equal(store.records.size, 1);

  // Together with an environment, the backend is a choice that must not be ignored.
  await assert.rejects(intake.create({ ...again, backend: 'cluster', environment: 'web' }, 'key', requester), {
    code: 'conflict',
    message: /作業環境 web .*反映されません/,
  });
});
