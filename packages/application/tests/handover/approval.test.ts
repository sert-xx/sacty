import assert from 'node:assert/strict';
import test from 'node:test';

import type { Correction } from '@sacty/contracts/policy';
import { actions, checkRef } from '@sacty/domain/task';

import { stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { change, createHandover, criterion, edit, only, pass, responses } from './support.js';

const carrying = { ...stock, carry_corrections: true };
const note = '在庫がない商品で空と表示されます';

test('an unfounded reason for no edit is weighed, and its repair needs a new approval', async () => {
  const { act, current, observe, present, reply, start } = createHandover(carrying);
  await reply(await present(only(await start(), 'implement'), '空\n'), pass());
  await act({ kind: 'accept' });
  const approved = await current();
  assert.ok(actions(approved).includes('publish'));

  const author = only(await act({ kind: 'revise', note }), 'implement');
  assert.equal(author.input.human_direction, note);
  assert.ok(!actions(await current()).includes('publish'));
  const reason = 'src/stock.ts は在庫がなければ 0 を返します';
  await reply(author, edit({}, reason));
  const judge = only(await observe(), 'decide');
  assert.equal(judge.input.author_note, `差分を変更しなかった理由「${reason}」`);
  const answers = Object.values(judge.input.answers ?? {}).map(({ answer }) => answer);
  assert.deepEqual(answers, [note]);

  const fix: Correction = {
    refs: [],
    basis: 'explicit',
    source: criterion,
    example: '在庫がないと空と表示される',
    expected: '空の代わりに 0 を表示する',
  };
  const repairing = only(await reply(judge, change(fix)), 'implement');
  assert.ok(repairing.input.repair?.includes(fix.expected));

  // The reason was about the earlier version. The problem is still asked about.
  const again = await present(repairing, '0\n');
  assert.equal(again.input.author_note, '表示を直しました');
  assert.equal(again.input.reports?.earlier.signals['earlier-1'].impact, fix.expected);
  await reply(again, pass(responses(again, 'keep')));
  const repaired = await current();
  assert.equal(repaired.state, 'ready');
  assert.notEqual(repaired.candidate?.digest, approved.candidate?.digest);
  assert.ok(!actions(repaired).includes('publish'));
  await act({ kind: 'accept' });
  assert.ok(actions(await current()).includes('publish'));
});

test('a founded reason for no edit still needs a new decision and a new approval', async () => {
  const { act, current, observe, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  await act({ kind: 'accept' });
  const approved = await current();

  await reply(only(await act({ kind: 'revise', note }), 'implement'), edit({}, '0 と表示されます'));
  await reply(only(await observe(), 'decide'), pass());
  const { candidate, decisions = [], state } = await current();
  assert.deepEqual([state, candidate?.id, decisions.length], ['ready', approved.candidate?.id, 2]);
  await assert.rejects(act({ kind: 'publish' }), { code: 'action' });
  await act({ kind: 'accept' });
  assert.equal((await current()).state, 'approved');
});

test('a rejected version is not published again without a new approval', async () => {
  const { act, annotate, current, present, reply, share, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  await act({ kind: 'accept' });

  await annotate('decision-1', 'reject');
  const rejected = await current();
  assert.equal(rejected.state, 'ready');
  for (const kind of ['accept', 'publish'] as const) assert.ok(!actions(rejected).includes(kind), kind);

  // Whoever lifts the rejection has not approved the version by that.
  await annotate('decision-1', 'clear');
  await share('resume');
  const resumed = await current();
  assert.deepEqual(resumed.candidate, rejected.candidate);
  assert.ok(!actions(resumed).includes('publish'));
  await assert.rejects(act({ kind: 'publish' }), { code: 'action' });

  await act({ kind: 'accept' });
  await act({ kind: 'publish' });
  assert.equal((await current()).state, 'published');
});

test('a rejection of an earlier version leaves the approval of the current one', async () => {
  const { act, annotate, current, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '空\n'), pass());
  const author = only(await act({ kind: 'revise', note }), 'implement');
  await reply(await present(author, '0\n'), pass());
  await act({ kind: 'accept' });

  await annotate('decision-1', 'reject');
  const task = await current();
  assert.equal(task.state, 'approved');
  assert.ok(actions(task).includes('publish'));
});

/** One change with two passes and two trials, because the author had nothing to edit in between. */
async function approvedTwice() {
  const world = createHandover();
  const { act, current, observe, present, reply, start } = world;
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  await act({ kind: 'accept' });
  await reply(only(await act({ kind: 'revise', note }), 'implement'), edit({}, '0 と表示されます'));
  await reply(only(await observe(), 'decide'), pass());
  await act({ kind: 'accept' });
  const { outputs = [], state } = await current();
  assert.deepEqual([outputs.length, state], [2, 'approved']);
  return { ...world, trials: outputs.map(({ ref }) => ref) };
}

test('a rejection stops the change in every trial, whichever pass a person opens', async () => {
  for (const ref of ['decision-1', 'decision-2']) {
    const { act, annotate, current, reuse, share, trials } = await approvedTwice();
    for (const trial of trials) assert.equal((await reuse(trial)).entries.length, 1);

    await annotate(ref, 'reject');
    const rejected = await current();
    assert.equal(rejected.state, 'ready', ref);
    for (const kind of ['accept', 'publish'] as const) assert.ok(!actions(rejected).includes(kind), kind);
    for (const { holds } of rejected.outputs ?? []) assert.deepEqual(holds, [ref]);
    for (const trial of trials) {
      await assert.rejects(reuse(trial), { code: 'sharing' }, `${ref} ${trial}`);
      await assert.rejects(share('resume', trial), { code: 'action' });
    }

    // The end of the rejection also concerns both, but permits nothing by itself.
    await annotate(ref, 'clear');
    for (const trial of trials) await assert.rejects(reuse(trial), { code: 'sharing' });
    await share('resume', trials[0]);
    for (const trial of trials) assert.equal((await reuse(trial)).entries.length, 1);
    await assert.rejects(act({ kind: 'publish' }), { code: 'action' });
    await act({ kind: 'accept' });
    await act({ kind: 'publish' });
    assert.equal((await current()).state, 'published');
  }
});

test('two rejections of one change have to be lifted one by one', async () => {
  const { annotate, reuse, share, trials } = await approvedTwice();
  await annotate('decision-1', 'reject');
  await annotate('decision-2', 'reject');
  await annotate('decision-1', 'clear');
  for (const trial of trials) await assert.rejects(share('resume', trial), { code: 'action' });
  await annotate('decision-2', 'clear');
  await share('resume');
  for (const trial of trials) assert.equal((await reuse(trial)).entries.length, 1);
});

test('a stop without a rejection reaches every trial of the change and keeps its approval', async () => {
  const { current, reuse, share, trials } = await approvedTwice();
  const [first, second] = trials;
  await share('stop', first);
  const stopped = await current();
  assert.equal(stopped.state, 'approved');
  assert.ok(!actions(stopped).includes('publish'));
  await assert.rejects(reuse(second), { code: 'sharing' });

  await share('resume', second);
  assert.ok(actions(await current()).includes('publish'));
  assert.equal((await reuse(first)).entries.length, 1);
});

test('a withdrawn log bars a return to the failed change until a person clears it and resumes', async () => {
  const { act, annotate, current, present, reply, share, start, verify } = createHandover();
  const stockEdit = edit({ 'src/stock.ts': file('0\n') });
  const checking = only(await reply(only(await start({ max_reworks: 0 }), 'implement'), stockEdit), 'verify');
  assert.deepEqual(await verify(checking, 'FAIL 在庫'), []);
  const { candidate: failed, outputs = [], verifications = [] } = await current();
  const log = checkRef(verifications[0].revision, 1);
  await annotate(log, 'withdraw');
  await reply(await present(only(await act({ kind: 'revise', note }), 'implement'), '欠品\n'), pass());

  const askBack = async () => only(await act({ kind: 'revise', note: '前の版に戻してください' }), 'implement');
  const refuse = async (): Promise<void> => {
    assert.deepEqual(await reply(await askBack(), stockEdit), []);
    const { candidate, problem } = await current();
    assert.match(problem?.message ?? '', /解除し、成果の引き継ぎを再開/);
    assert.notEqual(candidate?.digest, failed?.digest);
  };
  await refuse();
  // To clear the log is not enough, because a person has to resume the trial.
  await annotate(log, 'clear');
  await refuse();

  await share('resume', outputs[0].ref);
  await reply(await present(await askBack(), '0\n'), pass());
  const returned = await current();
  assert.deepEqual([returned.state, returned.candidate?.digest], ['ready', failed?.digest]);
  // Nothing of this permits a publication without a new approval.
  await assert.rejects(act({ kind: 'publish' }), { code: 'action' });
  await act({ kind: 'accept' });
  assert.ok(actions(await current()).includes('publish'));
});

test('a rejection under the earlier criteria leaves the approval under the amended ones', async () => {
  const { act, annotate, current, observe, present, reply, reuse, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  await act({ kind: 'amend', criterion: '負の数を表示しない' });
  await reply(only(await observe(), 'decide'), pass());
  await act({ kind: 'accept' });
  const [first, second] = (await current()).outputs ?? [];

  await annotate('decision-1', 'reject');
  const task = await current();
  assert.equal(task.state, 'approved');
  assert.ok(actions(task).includes('publish'));
  await assert.rejects(reuse(first.ref), { code: 'sharing' });
  assert.equal((await reuse(second.ref)).entries.length, 1);

  await annotate('decision-2', 'reject');
  assert.equal((await current()).state, 'ready');
});
