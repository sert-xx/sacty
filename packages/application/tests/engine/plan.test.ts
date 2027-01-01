import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Brief, Schedule } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { acceptPlan, acceptSchedule } from '../../src/engine/plan.js';
import { evidence } from '../../src/evidence.js';
import type { Transition } from '../../src/transitions.js';
import { authorId, createTurn, file, reply, type Setup, stored } from './author-support.js';

const brief: Brief = {
  goal: '在庫の表示を直す',
  criteria: ['在庫がなければ 0 を表示する'],
  approach: ['下限を設ける', '集計を直す'],
  excludes: [],
  question: '',
};

async function propose(proposal: Brief, task: Partial<Task> = {}): Promise<Transition> {
  const { deps, turn } = createTurn({ task: { stage: 'plan', ...task } });
  return acceptPlan(deps, turn, reply({}, { brief: proposal }));
}

test('a proposal waits for an approval and drops the basis of the earlier one', async () => {
  const basis = [{ source: '@1', quote: '下限', fact: '在庫は負にならない' }];
  const transition = await propose(brief, { proposal_evidence: basis, retries: 1 });
  const { next } = transition;
  assert.equal(next.after, 'proposal');
  assert.deepEqual(next.brief, brief);
  assert.equal(next.proposal_evidence, undefined);
  assert.equal(next.retries, 0);
  assert.deepEqual(stored(transition), [`proposal/${authorId}`]);
});

test('a proposal cannot drop a stated criterion or divide work that nobody coordinates', async () => {
  await assert.rejects(propose({ ...brief, criteria: ['別の条件'] }), { code: 'invalid' });
  const alone = { agent_names: { plan: 'lead', implement: 'lead' } };
  await assert.rejects(propose({ ...brief, parallel: true }, alone), { code: 'invalid' });
  const { next } = await propose({ ...brief, parallel: true });
  assert.equal(next.brief?.parallel, true);
});

const draft: Delta = { 'src/stock.mjs': file('floor\n') };
const replanning: Setup = {
  task: {
    stage: 'replan',
    brief,
    work_order: { trigger: '順序の見直し', completed: '下限を設けた' },
    merge: { id: 'merged', digest: digest(draft), summary: '下限を設けた' },
  },
  objects: [evidence('merge/merged', draft)],
};

async function order(schedule: Schedule, setup: Setup = replanning): Promise<Transition> {
  const { deps, turn } = createTurn(setup);
  return acceptSchedule(deps, turn, reply({}, { schedule }));
}

test('a schedule only orders the remaining work', async () => {
  const schedule = { reason: '共通の処理から進める', groups: [['共通の計算'], ['画面', '出力']] };
  const transition = await order(schedule);
  const { next } = transition;
  const record = {
    id: authorId,
    revision: 9,
    trigger: '順序の見直し',
    draft: digest(draft),
    schedule,
  };
  assert.deepEqual(next.schedules, [record]);
  assert.deepEqual(next.work_order, {
    trigger: '順序の見直し',
    completed: '下限を設けた',
    schedule,
    group: 1,
  });
  assert.deepEqual(next.parts, [{}]);
  assert.equal(next.stage, 'implement');
  assert.deepEqual(next.brief, brief);
  assert.deepEqual(next.merge, replanning.task?.merge);
  assert.deepEqual(stored(transition), [`schedule/${authorId}`]);
});

test('without a possible order, a person has to choose', async () => {
  const { next } = await order({ reason: '集計の対象を指定してください', groups: [] });
  assert.deepEqual(next.problem, { code: 'planning_question', message: '集計の対象を指定してください' });
  assert.equal(next.after, 'blocked');
  assert.equal(next.work_order, undefined);
  assert.equal(next.parts, undefined);
  assert.equal(next.schedules?.length, 1);
});

test('a schedule is refused if it is invalid, was not requested or rests on an altered draft', async () => {
  const schedule = { reason: '順に進める', groups: [['残りを直す']] };
  await assert.rejects(order({ ...schedule, groups: [['残り', '残り']] }), { code: 'invalid' });

  const { task, objects } = replanning;
  const unrequested = { ...task };
  delete unrequested.work_order;
  await assert.rejects(order(schedule, { task: unrequested, objects }), { code: 'snapshot' });
  await assert.rejects(order(schedule, { task, objects: [evidence('merge/merged', {})] }), {
    code: 'snapshot',
  });
});
