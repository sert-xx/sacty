import assert from 'node:assert/strict';
import test from 'node:test';

import type { Brief } from '@sacty/contracts/policy';

import { file } from '../engine/author-support.js';
import { base, createHandover, criterion, edit, only } from './support.js';

const brief: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: [criterion],
  approach: ['在庫の表示を直す', '一覧の表示を直す'],
  excludes: [],
  question: '',
  parallel: true,
};

/** A person has approved the division, so both authors are working. */
async function divided() {
  const handover = createHandover();
  await handover.start({ state: 'proposal', stage: 'plan', brief });
  const authors = await handover.act({ kind: 'approve' });
  const parts = authors.map(({ input }) => input.part);
  assert.deepEqual(parts, [1, 2]);
  return { ...handover, authors };
}

test('a resumed part that conflicts is completed from what both authors have made', async () => {
  const { act, authors, current, reply } = await divided();
  await reply(authors[0], edit({ 'src/stock.ts': file('0\n') }, '在庫を直しました'));
  assert.deepEqual(await act({ kind: 'pause' }), []);

  // Only the unfinished part runs again, and it does not see the work of the other one.
  const resumed = only(await act({ kind: 'resume' }), 'implement');
  assert.notEqual(resumed.id, authors[1].id);
  assert.deepEqual([resumed.input.part, resumed.files], [2, base]);

  const list = { 'src/view.ts': file('一覧\n') };
  const conflicting = edit({ 'src/stock.ts': file('なし\n'), ...list }, '一覧を直しました');
  const planner = only(await reply(resumed, conflicting), 'replan');
  const { approved_brief: approved, work_order: order } = planner.input;
  assert.deepEqual(approved, brief);
  assert.match(order?.trigger ?? '', /src\/stock\.ts/);
  assert.equal(order?.completed, '在庫を直しました / 一覧を直しました');
  assert.deepEqual(planner.files, { ...base, ...list });

  const schedule = { reason: '在庫の表示を先に決めます', groups: [['在庫と一覧の表示をそろえる']] };
  const author = only(await reply(planner, { schedule }), 'implement');
  assert.deepEqual([author.input.part, author.input.work_order?.schedule], [1, schedule]);
  assert.deepEqual(author.files, planner.files);

  const stock = { 'src/stock.ts': file('0 件\n') };
  const checking = only(await reply(author, edit(stock)), 'verify');
  assert.deepEqual(checking.files, { ...stock, ...list });
  const { candidate, merge, parts, reworks, work_order: left, ...task } = await current();
  assert.deepEqual(candidate?.paths, ['src/stock.ts', 'src/view.ts']);
  assert.deepEqual([merge, parts, left], [undefined, undefined, undefined]);
  assert.deepEqual([reworks, task.brief], [1, brief]);
});

test('an amendment leaves nothing of an unfinished division in the next version', async () => {
  const { act, authors, current, reply } = await divided();
  await reply(authors[0], edit({ 'src/stock.ts': file('-1\n') }));
  await act({ kind: 'pause' });

  const amended = '負の数を表示しない';
  const author = only(await act({ kind: 'amend', criterion: amended }), 'implement');
  assert.deepEqual([author.input.part, author.files], [undefined, base]);
  assert.deepEqual(author.input.criteria, [criterion, amended]);
  assert.deepEqual(author.input.approved_brief, brief);

  only(await reply(author, edit({ 'src/view.ts': file('一覧\n') })), 'verify');
  assert.deepEqual((await current()).candidate?.paths, ['src/view.ts']);
});
