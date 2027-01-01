import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Brief, Order } from '@sacty/contracts/policy';
import type { Part, Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { evidence } from '../../src/evidence.js';
import {
  accept,
  author,
  authorId,
  base,
  file,
  remoteSource,
  reply,
  type Setup,
  stored,
  verifiedVersion,
  versionOf,
} from './author-support.js';

const brief: Brief = {
  goal: '在庫の表示を直す',
  criteria: ['在庫がなければ 0 を表示する'],
  approach: ['下限を設ける', '集計を直す'],
  excludes: [],
  question: '',
  parallel: true,
};
const stock: Delta = { 'src/stock.mjs': file('floor\n') };
const sum: Delta = { 'src/sum.mjs': file('total\n') };

/** The other author has finished, and this reply completes the group. */
function lastReply(finished: Delta, task: Partial<Task> = {}, part: Partial<Part> = {}): Setup {
  const accepted: Part = { id: 'other', digest: digest(finished), summary: '集計を直した', ...part };
  return {
    task: { brief, parts: [accepted, {}], active: author(2), ...task },
    objects: [evidence('part/other', finished)],
  };
}

function scheduled(...groups: string[][]): Order {
  return { trigger: '順序の見直し', schedule: { reason: '共通の処理から進める', groups }, group: 1 };
}

test('finished work stays private while another author is still working', async () => {
  const setup: Setup = { task: { brief, parts: [{}, {}], active: author(1) } };
  const transition = await accept(setup, reply(stock));
  const { next } = transition;
  assert.deepEqual(next.parts, [{ id: authorId, digest: digest(stock), summary: '下限を設けました' }, {}]);
  assert.equal(next.candidate, undefined);
  assert.equal(next.stage, 'implement');
  assert.deepEqual(stored(transition), [`part/${authorId}`]);
});

test('the last reply merges the whole group into one version', async () => {
  const transition = await accept(lastReply(sum), reply(stock));
  const { next } = transition;
  assert.equal(next.candidate?.digest, digest(versionOf({ ...stock, ...sum })));
  assert.equal(next.candidate.summary, '集計を直した / 下限を設けました');
  assert.equal(next.parts, undefined);
  assert.equal(next.stage, 'verify');
  assert.deepEqual(stored(transition), [`version/${authorId}`]);
});

test('a first conflict is planned again without the disputed file', async () => {
  const setup = lastReply({ ...sum, 'src/stock.mjs': null });
  const transition = await accept(setup, reply(stock));
  const { next } = transition;
  assert.equal(next.stage, 'replan');
  assert.equal(next.reworks, 1);
  assert.equal(next.auto_planned, true);
  assert.equal(next.merge?.digest, digest(sum));
  assert.match(next.work_order?.trigger ?? '', /src\/stock\.mjs/);
  assert.deepEqual(next.brief, brief);
  assert.equal(next.candidate, undefined);
  assert.deepEqual(stored(transition), [`merge/${authorId}`]);
});

test('a second conflict is left to a single author, or to a person', async () => {
  const conflict = { ...sum, 'src/stock.mjs': null };
  const task: Partial<Task> = { auto_planned: true, work_order: scheduled(['表示', '集計']) };
  const { next } = await accept(lastReply(conflict, task), reply(stock));
  assert.deepEqual([next.stage, next.after, next.reworks], ['implement', 'queued', 1]);
  assert.match(next.repair ?? '', /src\/stock\.mjs/);
  assert.equal(next.work_order, undefined);
  assert.equal(next.parts, undefined);
  assert.equal(next.merge?.digest, digest(sum));

  const exhausted = await accept(lastReply(conflict, { ...task, max_reworks: 0 }), reply(stock));
  assert.deepEqual([exhausted.next.after, exhausted.next.problem?.code], ['blocked', 'rework_limit']);
  assert.equal(exhausted.next.merge?.digest, digest(sum));
  assert.equal(exhausted.next.candidate, undefined);
});

test('the originals of a disputed reply are stored with its draft', async () => {
  const known = { 'src/stock.mjs': base['src/stock.mjs'] };
  const task: Partial<Task> = {
    auto_planned: true,
    work_order: scheduled(['表示', '集計']),
    originals: { other: digest(known) },
  };
  const { objects = [], ...setup } = lastReply({ 'src/stock.mjs': null }, task);
  const remote = remoteSource({ ...setup, objects: [...objects, evidence('original/other', known)] });
  const transition = await accept(remote, reply({ ...stock, ...sum }, { originals: base }));
  assert.equal(transition.next.stage, 'implement');
  assert.deepEqual(transition.next.originals, {
    other: digest(known),
    [authorId]: digest({ 'src/sum.mjs': base['src/sum.mjs'] }),
  });
  assert.deepEqual(stored(transition).sort(), [`merge/${authorId}`, `original/${authorId}`]);
});

test('a dependency of one part is planned without using up a repair', async () => {
  const report = reply(stock, { dependency: '集計の形式を先に決める必要があります' });
  const { next } = await accept(lastReply(sum), report);
  assert.equal(next.stage, 'replan');
  assert.equal(next.reworks, 0);
  assert.equal(next.merge?.digest, digest({ ...stock, ...sum }));
  assert.match(next.work_order?.trigger ?? '', /集計の形式/);
});

test('the next group starts from the merged work', async () => {
  const setup: Setup = {
    task: {
      brief,
      auto_planned: true,
      work_order: scheduled(['共通の計算'], ['画面', '出力']),
      parts: [{}],
      active: author(1),
    },
  };
  const transition = await accept(setup, reply(stock));
  const { next, change } = transition;
  assert.equal(change.event.kind, 'checkpoint');
  assert.equal(next.work_order?.group, 2);
  assert.equal(next.work_order.completed, '下限を設けました');
  assert.deepEqual(next.parts, [{}, {}]);
  assert.equal(next.merge?.digest, digest(stock));
  assert.equal(next.candidate, undefined);
  assert.deepEqual(stored(transition), [`merge/${authorId}`]);
});

test('merged work over a limit is kept as a draft, never as a version', async () => {
  const transition = await accept({ ...lastReply(sum), project: { max_files: 1 } }, reply(stock));
  const { next } = transition;
  assert.deepEqual([next.after, next.problem?.code], ['blocked', 'scope']);
  assert.equal(next.merge?.digest, digest({ ...stock, ...sum }));
  assert.equal(next.parts, undefined);
  assert.equal(next.candidate, undefined);
  assert.deepEqual(stored(transition), [`merge/${authorId}`]);
});

test('a refused part leaves the finished ones as they are', async () => {
  const setup = lastReply(sum);
  const project = { allowed_paths: ['src/sum.mjs'] };
  const { next } = await accept({ ...setup, project }, reply(stock));
  assert.equal(next.problem?.code, 'scope');
  assert.deepEqual(next.parts, setup.task?.parts);
  assert.equal(next.merge, undefined);
});

test('altered or repeated work of a part is never merged', async () => {
  await assert.rejects(accept(lastReply(sum, {}, { digest: 'other' }), reply(stock)), { code: 'snapshot' });
  const repeated = lastReply(sum, { active: author(1) });
  await assert.rejects(accept(repeated, reply(stock)), { code: 'snapshot' });
});

test('a planned group without an edit still answers the request of a person', async () => {
  const version = verifiedVersion(stock);
  const setup: Setup = {
    task: {
      ...version.task,
      sent_back: [{ revision: 8, candidate_id: 'first', digest: version.content }],
      work_order: scheduled(['まとめて確かめる']),
      parts: [{}],
      active: author(1),
    },
    objects: version.objects,
  };
  const { next, change } = await accept(setup, reply({}));
  assert.equal(change.event.kind, 'revise_unchanged');
  assert.equal(next.stage, 'observe');
  assert.equal(next.parts, undefined);
  assert.equal(next.work_order, undefined);
});

test('a planned group that ends at the same version stops if nobody asked for a revision', async () => {
  const version = verifiedVersion(stock);
  const order = scheduled(['まとめて確かめる']);
  const setup: Setup = {
    task: { ...version.task, work_order: order, parts: [{}], active: author(1) },
    objects: version.objects,
  };
  for (const changes of [{}, stock]) {
    const { next } = await accept(setup, reply(changes));
    assert.deepEqual([next.after, next.problem?.code], ['blocked', 'unchanged']);
    assert.equal(
      next.problem?.message,
      '前回と同じ差分です。追加の自動修正は行いません。 未採用の実装報告「下限を設けました」',
    );
    assert.deepEqual(next.candidate, version.task.candidate);
    // The person can still read how the work was divided.
    assert.deepEqual(next.work_order, order);
  }
});
