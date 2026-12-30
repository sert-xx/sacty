import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Assessment, Brief, Lens, Opinion } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';
import { orderedAnswers } from '@sacty/domain/job';

import { evidence } from '../../src/evidence.js';
import { addTrial, resolveReferences, type Source } from '../../src/outputs.js';
import { newTask } from '../support.js';
import { createWorld, version, type World } from './support.js';

const unit = '単位も添える';
const plain = '単位は不要';
const event = { kind: 'saved', detail: '' };
/** A task that was accepted without an orchestrator, so that its reviewers decide. */
const reviewed: Partial<Task> = {
  agent_names: { plan: 'lead', implement: 'lead', review: 'lead' },
  stage: 'review',
};

/** The current settings have an orchestrator, so a new task can refer to any earlier result. */
function createReviewed(): World {
  const world = createWorld();
  const { roles } = world.pinned;
  roles.review = roles.decide;
  return world;
}

function assess(lens: Lens, changes: Partial<Opinion> = {}): Assessment {
  const opinion: Opinion = { verdict: 'pass', summary: '条件を満たします', findings: [], ...changes };
  return { lens, digest: digest(version), opinion };
}

function texts({ answers }: Task): string[] {
  return orderedAnswers(answers).map(({ answer }) => answer);
}

/** Ends the work on the current version with a trial. */
async function finish({ pinned, tasks }: World): Promise<Task> {
  const stored = await tasks.get('task');
  const next: Task = { ...structuredClone(stored.task), state: 'ready' };
  const record = evidence(`review/${next.revision}`, assess('acceptance'));
  const outcome = { status: 'verified', decision: '条件を満たします', required: 1 } as const;
  const trial = await addTrial({ tasks }, next, pinned, outcome, record);
  return (await tasks.save(stored, next, { event, objects: [record, trial] })).task;
}

/** What another task receives if it refers to the last result. */
async function refer({ outside, tasks }: World, { outputs = [] }: Task): Promise<Source> {
  const deps = { tasks, settings: outside.settings };
  const { entries } = await resolveReferences(deps, 'stock', [outputs.at(-1)?.ref ?? '']);
  return entries[0];
}

test('another task never receives a replaced direction as the current one', async () => {
  const modes: { changes: Partial<Task>; own: string[]; passed: string[] }[] = [
    { changes: {}, own: [unit, plain], passed: [unit, plain] },
    // Here the latest direction is not among the answers, so the earlier one would stand alone.
    { changes: reviewed, own: [unit], passed: [] },
  ];
  for (const { changes, own, passed } of modes) {
    const world = createReviewed();
    await world.act(await world.judged(changes), { kind: 'revise', note: unit });
    const revised = await world.act(await finish(world), { kind: 'revise', note: plain });
    assert.equal(revised.guidance, plain);
    assert.deepEqual(texts(revised), own);

    const task = await finish(world);
    const { artifact, reference } = await refer(world, task);
    assert.deepEqual(
      artifact.corrections?.map(({ answer }) => answer),
      passed,
    );
    for (const note of [unit, plain]) assert.equal(reference.text.includes(note), passed.includes(note), note);
    // The task itself keeps the record for its own workers and its history.
    assert.deepEqual(task.answers, revised.answers);
  }
});

test('without an orchestrator, an answer repeats only the review that asked', async () => {
  const world = createReviewed();
  const question = '単位は必要ですか';
  const task = await world.judged({
    ...reviewed,
    state: 'blocked',
    problem: { code: 'unsure', message: '' },
    input: { ...newTask().input, lenses: ['acceptance', 'scope'] },
    reviews: {
      acceptance: assess('acceptance', { verdict: 'unsure', summary: question }),
      scope: assess('scope'),
    },
  });
  const next = await world.act(task, { kind: 'answer', note: '個数で表示する' });
  assert.deepEqual([next.state, next.stage, next.problem], ['queued', 'review', undefined]);
  assert.deepEqual(next.reviews, { scope: assess('scope') });
  assert.deepEqual(next.candidate, task.candidate);

  // An answer comes with its question, so it stays with the result.
  const { artifact } = await refer(world, await finish(world));
  assert.deepEqual(artifact.corrections, [{ question, answer: '個数で表示する' }]);
});

test('without an orchestrator, a resumed task records only a direction that was replaced', async () => {
  for (const [note, replaced] of [
    [unit, []],
    [plain, [unit]],
  ] as const) {
    const world = createReviewed();
    const task = await world.keep({ ...reviewed, state: 'paused', guidance: unit });
    const next = await world.act(task, { kind: 'resume', note });
    assert.deepEqual([next.state, next.stage, next.guidance], ['queued', 'review', note]);
    assert.deepEqual(texts(next), replaced);
  }
});

test('without an orchestrator, an approval replaces the directions about the draft', async () => {
  const brief: Brief = {
    goal: '在庫がない商品も表示する',
    criteria: ['在庫がなければ 0 を表示する'],
    approach: ['表示を直す'],
    excludes: [],
    question: '',
  };
  const [first, second, agreed] = ['対象外を明記する', '方針を短くする', '在庫 0 も対象です'];
  const world = createReviewed();
  const { act, keep, tasks } = world;
  const draft = await keep({ ...reviewed, state: 'proposal', stage: 'plan', brief, guidance: first });
  const revised = await act(draft, { kind: 'revise', note: second });
  assert.deepEqual([revised.stage, revised.guidance, texts(revised)], ['plan', second, [first]]);

  const stored = await tasks.get('task');
  const { task } = await tasks.save(stored, { ...stored.task, state: 'proposal' }, { event });
  const next = await act(task, { kind: 'approve', note: agreed });
  assert.deepEqual([next.stage, next.guidance, texts(next)], ['implement', undefined, [agreed]]);
});
