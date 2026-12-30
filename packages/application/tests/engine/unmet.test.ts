import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Result, Unmet } from '@sacty/contracts/job';
import type { Judgment } from '@sacty/contracts/policy';
import type { Attempt, Space, UnmetRecord } from '@sacty/contracts/task';
import { unmetProblem } from '@sacty/domain/task';

import { acceptUnmet } from '../../src/engine/unmet.js';
import type { Transition } from '../../src/transitions.js';
import {
  author,
  authorId,
  createTurn,
  file,
  reply,
  type Setup,
  stored,
  verifiedVersion,
} from './author-support.js';
import { attempt } from './step-support.js';

const item: Unmet = {
  feature: '在庫API',
  reason: '最新の在庫数が条件に必要',
  done: '表の値を確認',
  remaining: '現在の在庫数を照会する',
};
const changes = { 'src/stock.mjs': file('limited\n') };
const record: UnmetRecord = { id: authorId, stage: 'implement', items: [item] };

/** The turn is frozen, so a report can only change the copy that it leads to. */
async function reported(setup: Setup, result: Result): Promise<Transition> {
  const { deps, turn } = createTurn(setup);
  return acceptUnmet(deps, turn, result, [item]);
}

function content({ change }: Transition, name: string): unknown {
  const object = (change.objects ?? []).find((saved) => saved.name === name);
  assert.ok(object, name);
  return JSON.parse(Buffer.from(object.data).toString());
}

test('the edits beside a report stay a draft and never become a version', async () => {
  const transition = await reported({}, reply(changes, { unmet: [item] }));
  const { next, change } = transition;
  assert.deepEqual([next.state, next.after, next.stage], ['cleaning', 'blocked', 'implement']);
  assert.deepEqual([next.unmet, next.problem], [record, unmetProblem(record)]);
  assert.deepEqual(next.merge, { id: authorId, digest: digest(changes), summary: '下限を設けました' });
  assert.deepEqual([next.candidate, next.retries, next.reworks], [undefined, 0, 0]);

  assert.deepEqual(stored(transition), [`merge/${authorId}`, `unmet/${authorId}`]);
  assert.deepEqual(content(transition, `merge/${authorId}`), changes);
  const { summary, usage } = reply({});
  assert.deepEqual(content(transition, `unmet/${authorId}`), { summary, unmet: [item], usage });
  assert.equal(change.event.kind, 'unmet');
  assert.match(change.event.detail, /在庫API.*未検証の下書き/);
});

test('a repair that is stopped keeps the verified version beside its draft', async () => {
  const { task, objects } = verifiedVersion({ 'src/sum.mjs': file('0\n') });
  const { next } = await reported({ task, objects }, reply(changes, { unmet: [item] }));
  assert.deepEqual([next.candidate, next.checks], [task.candidate, task.checks]);
  assert.equal(next.merge?.digest, digest({ 'src/sum.mjs': file('0\n'), ...changes }));
});

test('a report without any edit leaves the author every way to begin', async () => {
  const transition = await reported({}, { unmet: [item], usage: reply({}).usage });
  const { next } = transition;
  assert.deepEqual([next.after, next.unmet], ['blocked', record]);
  assert.deepEqual([next.merge, next.auto_planned], [undefined, undefined]);
  assert.deepEqual(stored(transition), [`unmet/${authorId}`]);
});

test('edits outside of the scope are dropped, but the report still reaches a person', async () => {
  const setup = { project: { allowed_paths: ['src/stock.mjs'] } };
  const outside = { ...changes, 'src/sum.mjs': null };
  const transition = await reported(setup, reply(outside, { unmet: [item] }));
  const { next, change } = transition;
  assert.deepEqual([next.after, next.unmet, next.problem], ['blocked', record, unmetProblem(record)]);
  assert.equal(next.merge, undefined);
  assert.deepEqual(stored(transition), [`unmet/${authorId}`]);
  assert.equal(change.event.kind, 'unmet');
  assert.match(change.event.detail, /引き継ぎません/);
});

test('without an orchestrator, the edits only stay on record', async () => {
  const task = { agent_names: { implement: 'lead', review: 'critic' } };
  const transition = await reported({ task }, reply(changes, { unmet: [item] }));
  assert.deepEqual([transition.next.after, transition.next.merge], ['blocked', undefined]);
  assert.deepEqual(stored(transition), [`merge/${authorId}`, `unmet/${authorId}`]);
  assert.match(transition.change.event.detail, /直前の版から/);
});

test('an outcome beside a report is not adopted at any other stage', async () => {
  const { task, objects } = verifiedVersion(changes);
  const { usage } = reply({});
  const { spec } = author();
  const observer: Attempt = { ...author(), spec: { ...spec, stage: 'observe' }, lens: 'scope' };
  const observing: Setup = { objects, task: { ...task, stage: 'observe', active: observer } };
  const observation = { summary: '確認しました', signals: [] };
  const observed = await reported(observing, { observation, unmet: [item], usage });
  assert.deepEqual([observed.next.stage, observed.next.after], ['observe', 'blocked']);
  assert.equal(observed.next.reports, undefined);
  assert.deepEqual(stored(observed), [`unmet/${authorId}`]);

  const lead: Attempt = { ...author(), spec: { ...spec, stage: 'decide' } };
  const deciding: Setup = { objects, task: { ...task, stage: 'decide', active: lead } };
  const judgment: Judgment = { verdict: 'unsure', action: '在庫数を確認してください', responses: [] };
  const decided = await reported(deciding, { judgment, unmet: [item], usage });
  assert.deepEqual([decided.next.stage, decided.next.after], ['decide', 'blocked']);
  assert.equal(decided.next.decisions, undefined);
  assert.deepEqual(decided.next.unmet, { ...record, stage: 'decide' });
});

test('an early observer stops the task only after the verification, and is not repeated beside it', async () => {
  const { task, content: version, objects } = verifiedVersion(changes);
  const runtime = 'e'.repeat(32);
  const spec = { image: 'worker', ttl_seconds: 180, runtime };
  const workspace: Space = {
    spec: { ...spec, id: runtime, stage: 'verify' },
    loaded: true,
    expires: 1_000_000,
  };
  const verifying = attempt('b', { spec: { ...spec, id: 'b'.repeat(32), stage: 'verify' }, digest: version });
  const observing = attempt('a', {
    spec: { ...spec, id: authorId, stage: 'observe' },
    digest: version,
    lens: 'scope',
    verify_id: verifying.spec.id,
  });
  const other = { ...item, remaining: '予約数を照会する' };
  const earlier: UnmetRecord = { id: 'c'.repeat(32), stage: 'observe', items: [item] };
  const setup: Setup = {
    objects,
    task: {
      candidate: task.candidate,
      stage: 'verify',
      workspace,
      active: observing,
      peers: [verifying],
      unmet: earlier,
    },
  };
  const { deps, turn } = createTurn(setup);
  const { next } = await acceptUnmet(deps, turn, { usage: reply({}).usage }, [item, other]);
  assert.deepEqual([next.state, next.after, next.problem], ['cleaning', 'queued', undefined]);
  assert.deepEqual(next.peers, [verifying]);
  // The person decides about all of it at once, and nothing is listed twice.
  assert.deepEqual(next.unmet, { ...earlier, items: [item, other] });
  assert.equal(next.deferred_problem?.code, 'unmet');
  assert.deepEqual([next.observer_retries, next.workspace?.retire], [undefined, undefined]);
});
