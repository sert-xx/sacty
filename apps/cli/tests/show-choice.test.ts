import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Service } from '@sacty/application/service';
import type { Config } from '@sacty/contracts/config';
import type { Detail, Task } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { detail, id, task } from './extra/support.js';
import { includes, output } from './support.js';

const config = { defaults: {}, projects: {} } as unknown as Config;
const methods = (shown: Detail): Partial<Service> => ({
  detail: async () => shown,
  current: async () => ({ config, revision: 0 }),
});
const show = (shown: Task): Promise<string> => output(['show', id], methods(detail({ task: shown })));

const survey = { commit: 'b', files: 1, bytes: 1, tests: 1, candidates: ['web', 'light'] };
/** As stored at intake: the first candidate, with the image that the choice itself runs in. */
const environment = { name: 'web', image: 'worker:1', reason: '候補から選びます', survey };
const base_image = { reference: 'worker:1', id: 'sha256:1234' };

test('the first candidate is not shown as the environment before the choice', async () => {
  // A choice that failed or was canceled has no result either.
  for (const state of ['running', 'blocked', 'canceled'] as const) {
    const choosing = task({ state, stage: 'choose', environment, base_image, runs: 1 });
    const text = await show(choosing);
    includes(text, [
      '  ·  base（仮） / local\n',
      [
        row('作業環境', '未選択', '候補から選びます'),
        row('  候補', 'web、light'),
        row('基本の作業環境', 'worker:1', '固定した実体 sha256:1234'),
      ].join('\n'),
    ]);
    assert.ok(!text.includes('作業環境 web') && !text.includes('選び方'), state);
    // Programs still get the record as it is stored.
    const stored = JSON.parse(
      await output(['-json', 'show', id], methods(detail({ task: choosing }))),
    ) as Detail;
    assert.deepEqual(stored.task.environment, environment);
  }
});

test('the rules of a registered project do not depend on the choice', async () => {
  const definition = { url: 'https://github.com/example/context.git', commit: 'c'.repeat(40), digest: 'd' };
  const text = await show(task({ state: 'running', stage: 'choose', environment, definition }));
  includes(text, ['  ·  base / local\n', row('作業環境', '未選択', '候補から選びます')]);
});

test('the chosen environment is shown with its image and who chose it', async () => {
  const chosen = {
    ...environment,
    name: 'light',
    image: 'light:1',
    reason: '版が一致',
    method: 'agent' as const,
  };
  const text = await show(task({ state: 'running', stage: 'implement', environment: chosen, base_image }));
  includes(text, [
    '  ·  base / local\n',
    `${row('作業環境 light', '版が一致', 'light:1')}\n${row('  選び方', 'AI が選択')}\n`,
  ]);
  assert.ok(!text.includes('未選択') && !text.includes('（仮）'));
});
