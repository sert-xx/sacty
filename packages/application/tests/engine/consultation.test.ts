import assert from 'node:assert/strict';
import test from 'node:test';

import type { Instructions } from '@sacty/contracts/job';
import { inspectionReport } from '@sacty/domain/project';

import { consultationInput } from '../../src/engine/consultation.js';
import { addInspection } from '../../src/outputs.js';
import { newTask } from '../support.js';
import { check, createWorld, pinned } from './input-support.js';

const [, lint] = pinned.project.checks;
const inspections = [{ check: 2, title: '依存関係', scope: 'package.json', impact: '更新が必要' }];

test('what an inspection has found only reaches internal work', async () => {
  const { deps, deliver, edit, turn } = await createWorld({
    changes: {
      stage: 'respond',
      input: { ...newTask().input, from: ['source@1'] },
      // The first answer was given during internal work and can name a finding.
      answers: {
        first: { question: '', answer: '依存関係の違反を直す', revision: 2 },
        second: { question: '', answer: '短くまとめる', revision: 6 },
      },
      private_through: 4,
    },
    project: { inspections },
  });
  const report = inspectionReport({ ...pinned.project, inspections }, [check(lint, 1, '非公開の検査ログ')]);
  await deliver('source', (draft) => addInspection(draft, report));

  const { input, sources } = await consultationInput(deps, turn());
  assert.deepEqual([input.mode, sources.internal], ['ask', true]);
  assert.equal(input.references?.[0].withheld, true);
  assert.deepEqual(Object.keys(input.answers ?? {}), ['second']);
  assert.doesNotMatch(JSON.stringify(input), /依存関係/);

  await edit((next) => void (next.internal_mode = 'plan'));
  const { input: internal } = await consultationInput(deps, turn());
  assert.equal(internal.mode, 'plan');
  assert.match(internal.references?.[0].text ?? '', /依存関係/);
  assert.deepEqual(Object.keys(internal.answers ?? {}), ['first', 'second']);
  // Neither the command nor its output is part of a report.
  assert.doesNotMatch(JSON.stringify(internal), /非公開の検査ログ/);
});

test('the last choice of a person decides the mode, and a change is no consultation', async () => {
  const { deps, edit, turn } = await createWorld({ changes: { stage: 'respond' } });
  await edit((next) => void (next.preference = 'research'));
  assert.equal((await consultationInput(deps, turn())).input.mode, 'research');
  for (const mode of ['quick', 'auto', 'prepare'] as const) {
    await edit((next) => void (next.preference = mode));
    await assert.rejects(consultationInput(deps, turn()), { code: 'snapshot' }, mode);
  }
});

test('only a consultation that can end with a proposal is told where the checks run', async () => {
  const survey = { commit: 'c0ffee', files: 1, bytes: 1, tests: 0 };
  const { deps, edit, turn } = await createWorld({
    changes: { stage: 'respond', environment: { name: 'web', image: 'worker', reason: '', survey } },
    fixed: { environment: { image: 'worker', tools: { node: '24' } } },
  });
  const environment = { name: 'web', tools: { node: '24' } };
  for (const mode of ['ask', 'plan', 'research', 'page'] as const) {
    await edit((next) => void (next.preference = mode));
    const { input } = await consultationInput(deps, turn());
    const expected = mode === 'ask' || mode === 'plan' ? environment : undefined;
    assert.deepEqual(input.environment, expected, mode);
  }
});

test('the quotes of an answer count the lines of the texts that were sent', async () => {
  const { deps, turn, request } = await createWorld({
    changes: { stage: 'respond', guidance: '短くまとめる', source_paths: ['src'] },
  });
  const texts = (input: Instructions) => ({ ...input, max_files: undefined, max_lines: undefined });
  const { input: sent } = await request();
  const { input: accepted } = await consultationInput(deps, turn());
  assert.deepEqual(texts(sent), texts(accepted));
  assert.deepEqual([sent.human_direction, sent.source_paths], ['短くまとめる', ['src']]);
});
