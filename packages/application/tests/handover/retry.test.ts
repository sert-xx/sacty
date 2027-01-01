import assert from 'node:assert/strict';
import test from 'node:test';

import type { Problem, Request } from '@sacty/contracts/job';
import type { Brief } from '@sacty/contracts/policy';

import { file } from '../engine/author-support.js';
import { createHandover, criterion, edit, only } from './support.js';

const brief: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: [criterion],
  approach: ['在庫の表示を直す', '一覧の表示を直す'],
  excludes: [],
  question: '',
  parallel: true,
};

/**
 * Lets the only waiting worker fail until the task stops. A pause in between
 * does not renew the automatic repetition, but the retry of a person does.
 * Returns the request that is repeated after that retry has failed as well.
 */
async function failRepeatedly(
  { act, current, reply }: ReturnType<typeof createHandover>,
  request: Request,
  problem: Problem,
): Promise<Request> {
  const { stage } = request;
  const repeated = only(await reply(request, { problem }), stage);
  assert.ok(repeated.input.repair?.includes(problem.message));
  assert.deepEqual(await act({ kind: 'pause' }), []);
  const resumed = only(await act({ kind: 'resume' }), stage);
  assert.equal(resumed.input.repair, repeated.input.repair);
  assert.deepEqual(await reply(resumed, { problem }), []);
  const stopped = await current();
  assert.deepEqual([stopped.state, stopped.problem], ['blocked', problem]);

  const retried = only(await act({ kind: 'retry' }), stage);
  assert.equal(retried.input.repair, undefined);
  return only(await reply(retried, { problem }), stage);
}

test('a retry of a person repeats only the missing report, and renews its repetition', async () => {
  const handover = createHandover();
  const { observe, reply, start, verify } = handover;
  const author = only(await start(), 'implement');
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const [acceptance, scope, maintenance] = await verify(checking);
  const observation = { summary: '確認しました', signals: [] };
  for (const request of [acceptance, maintenance]) await reply(request, { observation });

  const timeout = { code: 'timeout', message: '時間内に終わりませんでした。' };
  const last = await failRepeatedly(handover, scope, timeout);
  assert.equal(last.input.lens, 'scope');
  only(await observe(), 'decide');
});

test('a retry of a person repeats only the failed part, and renews its repetition', async () => {
  const handover = createHandover();
  const { act, reply, start } = handover;
  await start({ state: 'proposal', stage: 'plan', brief });
  const [first, second] = await act({ kind: 'approve' });
  const list = { 'src/view.ts': file('一覧\n') };
  await reply(second, edit(list));

  const invalid = { code: 'invalid_output', message: '応答の形式が違います。' };
  const last = await failRepeatedly(handover, first, invalid);
  assert.equal(last.input.part, 1);
  const stock = { 'src/stock.ts': file('0\n') };
  const checking = only(await reply(last, edit(stock)), 'verify');
  assert.deepEqual(checking.files, { ...stock, ...list });
});
