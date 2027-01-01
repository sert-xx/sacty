import assert from 'node:assert/strict';
import test from 'node:test';

import type { Problem, Result } from '@sacty/contracts/job';
import type { Opinion } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';

import { collect } from '../../src/engine/collect.js';
import type { Turn } from '../../src/engine/turn.js';
import type { NewTask } from '../../src/tasks.js';
import type { Transition } from '../../src/transitions.js';
import { newTask } from '../support.js';
import { attempt, configured, createWorld, pinned } from './step-support.js';

const { deps } = createWorld();
const usage = { input_tokens: 3, output_tokens: 2 };

function running(changes: Partial<NewTask>): Task {
  return { ...newTask({ state: 'running', ...changes }), revision: 4, created: 1, updated: 1 };
}

/** Every outcome is a new copy. The task of the turn has to stay as it was. */
async function collected(task: Task, result: Result): Promise<Transition> {
  const before = structuredClone(task);
  const turn: Turn = { task, pinned, settings: { config: configured(), revision: 0 }, slots: 0 };
  const transition = await collect(deps, turn, result);
  assert.deepEqual(task, before);
  assert.deepEqual(transition.next.usage, {
    input_tokens: before.usage.input_tokens + usage.input_tokens,
    output_tokens: before.usage.output_tokens + usage.output_tokens,
  });
  assert.ok(transition.next.traffic.received_bytes > before.traffic.received_bytes);
  return transition;
}

/** An observer that reads the version while a peer runs the last check. */
function overlapping(): Task {
  const runtime = 'e'.repeat(32);
  const spec = { image: 'worker', ttl_seconds: 180, runtime };
  const digest = 'version';
  return running({
    stage: 'verify',
    candidate: { id: 'edit', digest, paths: ['stock.ts'], added: 1, deleted: 0, summary: '0 を表示する' },
    workspace: { spec: { ...spec, id: runtime, stage: 'verify' }, loaded: true, expires: 1_000_000 },
    active: attempt('b', {
      spec: { ...spec, id: 'b'.repeat(32), stage: 'observe' },
      digest,
      lens: 'scope',
      verify_id: 'a'.repeat(32),
    }),
    peers: [attempt('a', { spec: { ...spec, id: 'a'.repeat(32), stage: 'verify' }, digest })],
  });
}

test('a result that breaks the contract is rejected before any of it counts', async () => {
  const task = running({ active: attempt('a') });
  const turn: Turn = { task, pinned, settings: { config: configured(), revision: 0 }, slots: 0 };
  // The stage has to answer the consultation.
  await assert.rejects(collect(deps, turn, { usage }), { code: 'invalid' });
  assert.equal(task.usage.input_tokens, 0);
});

test('a failed worker stops the task, and its usage counts', async () => {
  const problem: Problem = { code: 'limit', message: '利用上限に達しました。' };
  const task = running({ active: attempt('a'), problem: { code: 'invalid_output', message: '前の応答' } });
  const { next } = await collected(task, { problem, usage });
  assert.deepEqual([next.state, next.after], ['cleaning', 'blocked']);
  assert.deepEqual(next.problem, problem);
});

test('a total that cannot be recorded exactly leaves the recorded one', async () => {
  const total = { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 };
  const task = running({ active: attempt('a'), usage: total });
  const turn: Turn = { task, pinned, settings: { config: configured(), revision: 0 }, slots: 0 };
  const result: Result = { problem: { code: 'cli', message: '終了しました。' }, usage };
  const { next } = await collect(deps, turn, result);
  assert.equal(next.problem?.code, 'usage');
  assert.deepEqual(next.usage, total);
});

test('a rejected answer is requested once more, and its usage counts', async () => {
  const task = running({
    stage: 'review',
    active: attempt('a', {
      spec: { id: 'a'.repeat(32), image: 'worker', stage: 'review', ttl_seconds: 180 },
      lens: 'scope',
    }),
  });
  // There is no verified version that the opinion could be about.
  const opinion: Opinion = { verdict: 'pass', summary: '確認しました', findings: [] };
  const { next, change } = await collected(task, { opinion, usage });
  assert.deepEqual([next.state, next.after, next.retries], ['cleaning', 'queued', 1]);
  assert.equal(next.problem?.code, 'invalid_output');
  assert.equal(change.event.kind, 'retry_output');
  assert.equal(next.reviews, undefined);
});

test('an early observer without working tools leaves the verification alone', async () => {
  // An answer of another model than the requested one is not adopted either.
  for (const code of ['cli', 'unexpected_model']) {
    const problem: Problem = { code, message: '担当の処理が終了しました。' };
    const { next } = await collected(overlapping(), { problem, usage });
    assert.deepEqual([next.state, next.after], ['cleaning', 'queued'], code);
    assert.deepEqual(next.deferred_problem, problem);
    assert.equal(next.problem, undefined);
    assert.equal(next.workspace?.retire, undefined);
    assert.equal(next.peers?.length, 1);
  }
});

test('an early observer that ran out of time is repeated after the verification', async () => {
  const problem: Problem = { code: 'timeout', message: '時間内に終わりませんでした。' };
  const { next } = await collected(overlapping(), { problem, usage });
  assert.deepEqual(next.observer_retries, { scope: problem.message });
  assert.equal(next.deferred_problem, undefined);
  assert.equal(next.after, 'queued');
});
