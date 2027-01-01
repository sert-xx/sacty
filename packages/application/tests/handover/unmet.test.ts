import assert from 'node:assert/strict';
import test from 'node:test';

import type { Comparison } from '@sacty/contracts/config';
import type { Request, Unmet } from '@sacty/contracts/job';
import type { Brief, Deliverable, Judgment, Opinion } from '@sacty/contracts/policy';
import type { PinnedProject } from '@sacty/contracts/task';
import { orderedAnswers, sampleKey } from '@sacty/domain/job';
import { actions, verified } from '@sacty/domain/task';

import { stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { newTask } from '../support.js';
import { base, createHandover, criterion, edit, only, pass, responses } from './support.js';

const item: Unmet = {
  feature: '在庫API',
  reason: '最新の在庫数が条件に必要',
  done: '表の値を確認',
  remaining: '現在の在庫数を照会する',
};
const unmet = [item];
const answer = '現在の在庫数は 3 件でした';

function response(text: string, unknowns: string[]): { response: Deliverable } {
  return {
    response: { reason: '在庫数の質問のため', answer: text, evidence: [], assumptions: [], unknowns },
  };
}

/** What a worker is told about the work that an earlier one could not do. */
function answersOf({ input }: Request): string[] {
  return Object.values(input.answers ?? {}).map((entry) => {
    assert.match(entry.question, /「在庫API」現在の在庫数を照会する/);
    return entry.answer;
  });
}

test('a consultation without a required query is only delivered after an answer', async () => {
  const { act, current, reply, start } = createHandover();
  const asked = only(await start({ stage: 'respond' }), 'respond');
  const partial = response('表では 2 件です', ['現在の在庫数']);
  assert.deepEqual(await reply(asked, { ...partial, unmet }), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem?.code], ['blocked', 'respond', 'unmet']);
  assert.deepEqual(stopped.unmet, { id: asked.id, stage: 'respond', items: unmet });
  assert.equal(stopped.outputs, undefined);
  assert.deepEqual(actions(stopped), ['answer', 'cancel']);

  const again = only(await act({ kind: 'answer', note: answer }), 'respond');
  assert.deepEqual(answersOf(again), [answer]);
  // An open point that the request can do without never stops a delivery.
  await reply(again, response('現在は 3 件です', ['単価は確認していません']));
  const delivered = await current();
  assert.deepEqual([delivered.state, delivered.unmet], ['delivered', undefined]);
  assert.equal(delivered.outputs?.length, 1);
});

test('the same report after an answer waits for a person again instead of repeating', async () => {
  const { act, current, reply, start } = createHandover();
  await reply(only(await start({ stage: 'respond' }), 'respond'), { unmet });
  const again = only(await act({ kind: 'answer', note: '後で確認します' }), 'respond');
  assert.deepEqual(await reply(again, { unmet }), []);
  const { retries, runs, state, unmet: record } = await current();
  assert.deepEqual([state, record?.id, runs, retries], ['blocked', again.id, 2, 0]);

  const last = only(await act({ kind: 'answer', note: answer }), 'respond');
  assert.deepEqual(answersOf(last), ['後で確認します', answer]);
  await reply(last, { unmet });
  await act({ kind: 'cancel' });
  assert.equal((await current()).state, 'canceled');
});

test('an unfinished change goes on after the answer and is verified as a whole', async () => {
  const { act, current, observe, reply, start, verify } = createHandover();
  const list = { 'src/view.ts': file('一覧\n') };
  const author = only(await start(), 'implement');
  assert.deepEqual(await reply(author, { ...edit(list, '一覧を直しました'), unmet }), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.candidate], ['blocked', undefined]);
  assert.deepEqual(actions(stopped), ['answer', 'cancel', 'amend']);

  const resumed = only(await act({ kind: 'answer', note: answer }), 'implement');
  assert.deepEqual(resumed.files, { ...base, ...list });
  assert.deepEqual(answersOf(resumed), [answer]);
  assert.match(Object.values(resumed.input.answers ?? {})[0].question, /未検証.*一覧を直しました/);

  const checking = only(await reply(resumed, edit({ 'src/stock.ts': file('3\n') })), 'verify');
  assert.deepEqual((await current()).candidate?.paths, ['src/stock.ts', 'src/view.ts']);
  await verify(checking);
  const judge = only(await observe(), 'decide');
  assert.deepEqual(answersOf(judge), [answer]);
  await reply(judge, pass());
  await act({ kind: 'accept' });
  assert.equal((await current()).state, 'approved');
});

test('a verified version cannot be accepted while its decision misses required work', async () => {
  const { act, current, present, reply, start } = createHandover();
  const judge = await present(only(await start(), 'implement'), '0\n');
  assert.deepEqual(await reply(judge, { unmet }), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.decisions], ['blocked', 'decide', undefined]);
  for (const kind of ['accept', 'retry', 'resume'] as const) {
    await assert.rejects(act({ kind }), { code: 'action' }, kind);
  }

  // The version and its checks stay. Only the judgment is requested again.
  const again = only(await act({ kind: 'answer', note: '照会は不要です' }), 'decide');
  assert.equal(again.input.candidate_digest, judge.input.candidate_digest);
  await reply(again, pass());
  await act({ kind: 'accept' });
  const { state, verifications } = await current();
  assert.deepEqual([state, verifications?.length], ['approved', 1]);
});

test('only the review that misses required work is repeated, and a later answer stays the newer one', async () => {
  const { act, current, reply, start, verify } = createHandover();
  const opinion = (verdict: Opinion['verdict'], summary: string): { opinion: Opinion } => ({
    opinion: { verdict, summary, findings: [] },
  });
  const open = await start({
    agent_names: { implement: 'lead', review: 'lead' },
    input: { ...newTask().input, lenses: ['acceptance', 'scope'] },
  });
  const author = only(open, 'implement');
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const first = only(await verify(checking), 'review');
  const second = only(await reply(first, opinion('pass', '条件を満たします')), 'review');
  assert.deepEqual([first.input.lens, second.input.lens], ['acceptance', 'scope']);
  assert.deepEqual(await reply(second, { unmet }), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem?.code], ['blocked', 'review', 'unmet']);
  assert.deepEqual(Object.keys(stopped.reviews ?? {}), ['acceptance']);
  assert.deepEqual(actions(stopped), ['answer', 'cancel']);

  const postponed = '後で確認します';
  const again = only(await act({ kind: 'answer', note: postponed }), 'review');
  assert.equal(again.input.lens, 'scope');
  assert.deepEqual(answersOf(again), [postponed]);

  // The reviewer now asks on its own. A worker takes the last answer as the current one.
  assert.deepEqual(await reply(again, opinion('unsure', '在庫数を確認できません')), []);
  assert.equal((await current()).problem?.code, 'unsure');
  const last = only(await act({ kind: 'answer', note: answer }), 'review');
  const given = orderedAnswers(last.input.answers).map((entry) => entry.answer);
  assert.deepEqual(given, [postponed, answer]);

  await reply(last, opinion('pass', '範囲内です'));
  await act({ kind: 'accept' });
  const { state, verifications } = await current();
  assert.deepEqual([state, verifications?.length], ['approved', 1]);
});

test('a repair from the original still starts there after a stop without any edit', async () => {
  const comparison: Comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '在庫の操作' };
  const { act, observe, reply, start, verify } = createHandover({ ...stock, comparison });
  const measure = (request: Request, value: string): Promise<Request[]> => {
    const key = sampleKey(request.id, comparison.command, request.probe_input ?? '');
    return reply(request, { sample: { key, status: 'ok', value } });
  };
  const first = only(await start(), 'implement');
  await verify(only(await reply(first, edit({ 'src/stock.ts': file('空\n') })), 'verify'));
  const proposer = only(await observe(), 'observe');
  const observation = { summary: '在庫 0 件を表示する', signals: [], probe_input: '{"stock":0}' };
  const before = only(await reply(proposer, { observation }), 'verify');
  const after = only(await measure(before, '{"shown":"-"}'), 'verify');
  const judge = only(await measure(after, '{"shown":""}'), 'decide');
  const judgment: Judgment = {
    verdict: 'change',
    action: '原版から組み直します',
    repair_from: 'original',
    responses: responses(judge, 'fix'),
    corrections: [
      {
        refs: ['comparison-1'],
        basis: 'explicit',
        source: criterion,
        example: '在庫がないと何も表示されない',
        expected: '在庫がない時に 0 と表示する',
      },
    ],
  };
  const sent = only(await reply(judge, { judgment }), 'implement');
  assert.deepEqual(sent.files, base);

  assert.deepEqual(await reply(sent, { unmet }), []);
  const resumed = only(await act({ kind: 'answer', note: answer }), 'implement');
  assert.deepEqual(resumed.files, base);
  assert.deepEqual(answersOf(resumed), [answer]);
});

test('an early observer that misses required work leaves the other results intact', async () => {
  const checks = [
    ['npm', 'test'],
    ['npm', 'run', 'lint'],
  ];
  const project: PinnedProject = { ...stock, checks, overlap_observations: true };
  const { act, current, observe, progress, reply, start, verify } = createHandover(project);
  const author = only(await start(), 'implement');
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const [verifying, first, ...others] = await progress(checking, 1);
  assert.equal(first.input.lens, 'acceptance');
  const open = await reply(first, { unmet });
  assert.deepEqual(
    open.map(({ id }) => id),
    [verifying, ...others].map(({ id }) => id),
  );
  await verify(verifying);
  assert.deepEqual(await observe(), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem?.code], ['blocked', 'observe', 'unmet']);
  assert.ok(verified(stopped));
  assert.deepEqual(Object.keys(stopped.reports ?? {}).sort(), ['maintenance', 'scope']);

  const missing = only(await act({ kind: 'answer', note: answer }), 'observe');
  assert.equal(missing.input.lens, 'acceptance');
  assert.deepEqual(answersOf(missing), [answer]);
  only(await observe(), 'decide');
  assert.equal((await current()).verifications?.length, 1);
});

test('a part that misses required work is planned again with the answer and all finished parts', async () => {
  const { act, current, reply, start } = createHandover();
  const brief: Brief = {
    goal: '在庫がない商品も表示する',
    criteria: [criterion],
    approach: ['在庫の表示を直す', '一覧の表示を直す'],
    excludes: [],
    question: '',
    parallel: true,
  };
  await start({ state: 'proposal', stage: 'plan', brief });
  const authors = await act({ kind: 'approve' });
  const shown = { 'src/stock.ts': file('0\n') };
  const list = { 'src/view.ts': file('一覧\n') };
  const open = await reply(authors[0], { ...edit(shown, '在庫を直しました'), unmet });
  assert.equal(only(open, 'implement').id, authors[1].id);
  assert.deepEqual(await reply(authors[1], edit(list, '一覧を直しました')), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem?.code], ['blocked', 'replan', 'unmet']);
  assert.deepEqual([stopped.candidate, stopped.reworks], [undefined, 0]);

  const planner = only(await act({ kind: 'answer', note: answer }), 'replan');
  assert.deepEqual(planner.files, { ...base, ...shown, ...list });
  assert.match(planner.input.work_order?.trigger ?? '', /在庫API/);
  assert.deepEqual(answersOf(planner), [answer]);
});
