import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { NewInput, Task } from '@sacty/contracts/task';

import { createIntake } from '../src/intake.js';
import { issueKey, openTasks } from '../src/tasks.js';
import { memoryStore, newTask, requester } from './support.js';

const config = { projects: { tools: { github: 'example/tools' } } } as unknown as Config;

test('nobody is told to go on with a canceled task of an issue', async () => {
  const store = memoryStore();
  const tasks = openTasks(store);
  // An issue that is already known needs neither Git nor GitHub.
  const deps = { tasks, settings: async () => ({ config, revision: 0 }) };
  const intake = createIntake(deps as unknown as Parameters<typeof createIntake>[0]);

  const key = issueKey('example/tools', 3);
  const draft = newTask({ stage: 'implement' });
  const input = { ...draft.input, project: 'tools', issue: 3, environment: 'web' };
  const event = { kind: 'created', detail: '' };
  const { task } = await tasks.create({ key, input_hash: digest(key) }, { ...draft, input }, { event });

  const again: NewInput = { project: 'tools', issue: 3, mode: 'quick', criteria: ['0 を表示する'] };
  const goOn = 'その依頼を続けるなら、作業環境の指定を外してください';
  const over = 'その依頼は取り消されているため、続けられません';
  const cases: [Partial<Task>, string][] = [
    [{ state: 'running' }, goOn],
    [{ state: 'stopping', after: 'paused' }, goOn],
    // The cancellation is only waiting for the removal of the last attempt.
    [{ state: 'stopping', after: 'canceled' }, over],
    [{ state: 'blocked', after: 'canceled' }, over],
    [{ state: 'canceled', after: undefined }, over],
  ];
  for (const [changes, advice] of cases) {
    const stored = await tasks.get(task.id);
    await tasks.save(stored, { ...structuredClone(stored.task), ...changes }, { event });
    await assert.rejects(
      intake.create({ ...again, environment: 'light' }, 'key', requester),
      {
        code: 'conflict',
        message: new RegExp(
          `作業環境 light .*${task.id} .*反映されません。${advice}。指定した作業環境で進めるなら、Issue を指定せずに`,
        ),
      },
      JSON.stringify(changes),
    );
  }

  // Without another environment, the issue still leads to its canceled task and starts nothing.
  const found = await intake.create(again, 'key', requester);
  assert.deepEqual([found.id, found.state, store.records.size], [task.id, 'canceled', 1]);
});
