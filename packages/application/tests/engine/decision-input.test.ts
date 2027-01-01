import assert from 'node:assert/strict';
import test from 'node:test';

import type { DecisionRecord } from '@sacty/contracts/policy';

import { decisionInput } from '../../src/engine/decision-input.js';
import { evidence } from '../../src/evidence.js';
import type { NewTask } from '../../src/tasks.js';
import {
  candidate,
  compared,
  comparison,
  createWorld,
  operation,
  passed,
  reported,
  sample,
  version,
} from './input-support.js';

const judging: Partial<NewTask> = { ...passed, stage: 'decide' };

/** A decision on an earlier version that asked for another result of the operation. */
function earlier(id: string): DecisionRecord {
  return {
    id,
    candidate_id: 'implement-0',
    digest: 'd0',
    inputs: 'inputs',
    reports: {},
    judgment: {
      verdict: 'change',
      action: '下限を直す',
      responses: [{ ref: 'comparison-1', use: 'fix', reason: '依頼にない変化' }],
    },
  };
}

test('a decision answers every report and every earlier decision that still stands', async () => {
  const signal = { file: 'src/stock.mjs', line: 1, fact: '負数になる', impact: '誤表示', uncertainty: '' };
  // The author left a version as it was, so it passed twice. A person has rejected one of the passes.
  const passes = ['decide-3', 'decide-4'].map((id): DecisionRecord => ({
    ...earlier(id),
    judgment: { verdict: 'pass', action: '条件を満たします', responses: [] },
  }));
  const { current, edit, request, problem } = await createWorld({
    changes: {
      ...judging,
      reports: reported({ acceptance: [signal] }),
      decisions: [earlier('decide-1'), earlier('decide-2'), ...passes],
      feedback: [
        { revision: 1, ref: 'decision-1', mode: 'reject', reason: '前提が違う' },
        { revision: 1, ref: 'decision-3', mode: 'reject', reason: '前提が違う' },
      ],
    },
  });
  const { input } = await request();
  assert.deepEqual(input.reports?.acceptance.signals, { 'acceptance-1': signal });
  assert.deepEqual(
    input.prior_decisions?.map(({ id }) => id),
    ['decide-2'],
  );
  assert.deepEqual([input.patch, input.evidence?.length], [version.patch, 2]);
  assert.deepEqual([input.author_note, input.repair_bases], [candidate.summary, undefined]);

  // The author has left the version as it is, so only the reason answers the last request.
  const reply = '境界の例は 0 になります';
  await edit((next) => void (next.candidate = { ...candidate, kept: 2, reply }));
  assert.equal(decisionInput(current()).author_note, `差分を変更しなかった理由「${reply}」`);
  // An earlier record holds no reason, and the summary is about an older request.
  await edit((next) => void (next.candidate = { ...candidate, kept: 2 }));
  assert.equal(decisionInput(current()).author_note, undefined);
  // Without all of the reports, there is nothing to decide yet.
  await edit((next) => void delete next.reports?.scope);
  assert.equal((await problem()).code, 'snapshot');
  await edit((next) => void delete next.candidate);
  assert.throws(() => decisionInput(current()), { code: 'snapshot' });
});

test('a ruling is offered the same choices when it is requested and when it is accepted', async () => {
  const { current, edit, request } = await createWorld({
    changes: { ...judging, reports: reported(), decisions: [earlier('decide-1')] },
    project: { comparison },
  });
  await edit((next) => {
    const reading = { before: sample('{"left":1}'), after: sample('{"left":0}'), status: 'different' } as const;
    const origin = { candidate_id: 'implement-0', digest: 'd0' };
    const first = compared(next, { ...operation, ...reading, ...origin, id: 'measure-1' });
    next.behavior = [first];
    const second = compared(next, { ...reading, id: 'measure-2', trend: 'unchanged' });
    next.behavior = [first, second];
    return [evidence('behavior/measure-1', first), evidence('behavior/measure-2', second)];
  });
  const { input } = await request();
  // The repair of the earlier version has not changed the reading.
  assert.equal(input.repeated_sample, true);
  assert.deepEqual(input.repair_bases, ['current', 'original', 'previous']);
  assert.match(input.comparison ?? '', /2 件の出庫/);
  assert.deepEqual(input, { ...input, ...decisionInput(current()) });

  await edit((next) => void (next.reworks = next.max_reworks));
  assert.deepEqual(decisionInput(current()).repair_bases, ['current']);
});
