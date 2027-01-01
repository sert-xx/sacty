import assert from 'node:assert/strict';
import test from 'node:test';

import type { Comparison } from '@sacty/contracts/config';
import type { Request, Result } from '@sacty/contracts/job';
import type { Judgment, Signal } from '@sacty/contracts/policy';
import type { PinnedProject } from '@sacty/contracts/task';
import { sampleKey } from '@sacty/domain/job';
import { verified } from '@sacty/domain/task';

import { stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { base, createHandover, criterion, edit, only, pass, responses } from './support.js';

const checks = [
  ['npm', 'test'],
  ['npm', 'run', 'lint'],
];
const overlapping: PinnedProject = { ...stock, checks, overlap_observations: true };
const lenses = ['acceptance', 'scope', 'maintenance'];
const signal: Signal = {
  file: 'src/stock.ts',
  line: 1,
  fact: '0 が文字列として表示される',
  impact: '在庫の順に並ばない',
  uncertainty: '',
};
const report = { observation: { summary: '並び順を確認しました', signals: [signal] } };

/** A version that three observers read while the last check still runs on it. */
async function overlapped() {
  const handover = createHandover(overlapping);
  const author = only(await handover.start(), 'implement');
  const checking = only(await handover.reply(author, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  assert.equal(checking.progress, true);
  const [verifying, ...observers] = await handover.progress(checking, 1);
  assert.equal(verifying.id, checking.id);
  assert.deepEqual(lensesOf(observers), lenses);
  return { ...handover, verifying, observers };
}

function lensesOf(requests: readonly Request[]): (string | undefined)[] {
  return requests.map(({ input }) => input.lens);
}

/** Nothing of the stopped work is left, so a retry verifies and observes the version from the beginning. */
async function startsAgain({ act, current, progress }: ReturnType<typeof createHandover>, code: string) {
  const task = await current();
  assert.deepEqual([task.state, task.stage, task.problem?.code], ['blocked', 'verify', code]);
  assert.deepEqual([task.checks, task.verifications, task.reports], [undefined, undefined, undefined]);
  assert.deepEqual([task.active, task.peers, task.workspace], [undefined, undefined, undefined]);
  const [, ...observers] = await progress(only(await act({ kind: 'retry' }), 'verify'), 1);
  assert.deepEqual(lensesOf(observers), lenses);
}

test('an early report reaches every decision on its version, also after an added check', async () => {
  const { act, config, current, observe, observers, progress, reply, verify, verifying } = await overlapped();
  for (const { input } of observers) assert.deepEqual([input.code_only, input.evidence], [true, undefined]);

  await reply(observers[0], report);
  const remaining = (await verify(verifying)).map(({ id }) => id);
  assert.deepEqual(remaining, [observers[1].id, observers[2].id]);
  const judge = only(await observe(), 'decide');
  assert.deepEqual(judge.input.reports?.acceptance.signals, { 'acceptance-1': signal });

  const action = '型の検査を追加してください';
  const lacking: Judgment = { verdict: 'needs_check', action, responses: responses(judge, 'ask') };
  assert.deepEqual(await reply(judge, { judgment: lacking }), []);
  config.projects.stock = { ...overlapping, checks: [...checks, ['npm', 'run', 'types']] };
  const repeated = only(await act({ kind: 'recheck' }), 'verify');
  assert.equal(repeated.checks?.length, 3);
  // The code is the same, so no observer has to read it again.
  only(await progress(repeated, 2), 'verify');
  const again = only(await verify(repeated), 'decide');
  assert.deepEqual(again.input.reports, judge.input.reports);
  assert.equal(again.input.prior_decisions?.length, 1);
  await reply(again, pass(responses(again, 'dismiss')));
  await act({ kind: 'accept' });
  assert.equal((await current()).state, 'approved');
});

test('a withdrawn permission ends a verification and its observers without adopting their results', async () => {
  const handover = await overlapped();
  const { config, current, observers, reply, verify, verifying } = handover;
  await reply(observers[0], report);
  assert.deepEqual(Object.keys((await current()).reports ?? {}), ['acceptance']);

  config.projects.stock = { ...overlapping, overlap_observations: false };
  // The checks have passed, but nobody may use that any more.
  assert.deepEqual(await verify(verifying), []);
  config.projects.stock = overlapping;
  await startsAgain(handover, 'revoked');
});

test('a verification that ran out of time takes the early reports with it', async () => {
  const handover = await overlapped();
  const { observers, reply, verifying } = handover;
  await reply(observers[0], report);
  const problem = { code: 'timeout', message: '検証が制限時間を超えました。' };
  assert.deepEqual(await reply(verifying, { problem }), []);
  await startsAgain(handover, 'timeout');
});

test('early reports on a version that fails its last check reach nobody', async () => {
  const { current, observe, observers, progress, reply, verify, verifying } = await overlapped();
  await reply(observers[0], report);
  // The observers that still run end with their environment. Only the author of the repair remains.
  const author = only(await verify(verifying, 'FAIL lint'), 'implement');
  assert.match(author.input.repair ?? '', /検証 2 が終了コード 1/);
  assert.ok(!JSON.stringify(author.input).includes(signal.fact));
  assert.equal((await current()).reports, undefined);

  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0 個\n') })), 'verify');
  const [repeated, ...others] = await progress(checking, 1);
  assert.deepEqual(lensesOf(others), lenses);
  assert.notEqual(others[0].input.candidate_digest, observers[0].input.candidate_digest);
  await verify(repeated);
  const judge = only(await observe(), 'decide');
  assert.deepEqual(judge.input.reports?.acceptance.signals, {});
});

test('an observer whose tools fail stops the task only after the verification, which is kept', async () => {
  const { act, current, observe, observers, reply, verify, verifying } = await overlapped();
  const problem = { code: 'cli', message: '担当の処理が終了しました。' };
  const others = await reply(observers[0], { problem });
  assert.deepEqual(
    others.map(({ id }) => id),
    [verifying.id, observers[1].id, observers[2].id],
  );
  await verify(verifying);
  assert.deepEqual(await observe(), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem], ['blocked', 'observe', problem]);
  assert.ok(verified(stopped));

  const missing = only(await act({ kind: 'retry' }), 'observe');
  assert.equal(missing.input.lens, 'acceptance');
  const judge = only(await reply(missing, report), 'decide');
  assert.deepEqual(judge.input.reports?.acceptance.signals, { 'acceptance-1': signal });
  assert.equal((await current()).verifications?.length, 1);
});

const comparison: Comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '在庫の操作' };
const operation = '{"stock":0}';

function measured({ id, probe_input: input = '' }: Request, value: string): Omit<Result, 'usage'> {
  return { sample: { key: sampleKey(id, comparison.command, input), status: 'ok', value } };
}

test('a repair from the original starts there again after a pause, and is measured alike', async () => {
  const { act, observe, reply, start, verify } = createHandover({ ...stock, comparison });
  const first = only(await start(), 'implement');
  await verify(only(await reply(first, edit({ 'src/stock.ts': file('空\n') })), 'verify'));
  const proposer = only(await observe(), 'observe');
  assert.equal(proposer.input.lens, 'counterexample');
  const observation = { summary: '在庫 0 件を表示する', signals: [], probe_input: operation };
  const before = only(await reply(proposer, { observation }), 'verify');
  assert.deepEqual([before.probe_input, before.files], [operation, base]);
  const after = only(await reply(before, measured(before, '{"shown":"-"}')), 'verify');
  assert.deepEqual(after.files['src/stock.ts'], file('空\n'));
  const judge = only(await reply(after, measured(after, '{"shown":""}')), 'decide');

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
  assert.match(sent.input.repair ?? '', /原版からの組み直し/);
  assert.deepEqual(sent.files, base);
  await act({ kind: 'pause' });
  const resumed = only(await act({ kind: 'resume' }), 'implement');
  assert.notEqual(resumed.id, sent.id);
  assert.deepEqual([resumed.files, resumed.input], [sent.files, sent.input]);

  // The reply is applied to the files that were sent, not to the rejected version.
  const list = { 'src/view.ts': file('0\n') };
  const checking = only(await reply(resumed, edit(list)), 'verify');
  assert.deepEqual(checking.files, { ...base, ...list });
  await verify(checking);
  const repeated = only(await observe(), 'verify');
  assert.deepEqual([repeated.probe_input, repeated.files], [operation, base]);
});
