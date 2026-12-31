import assert from 'node:assert/strict';
import test from 'node:test';

import type { Request } from '@sacty/contracts/job';
import type { Correction } from '@sacty/contracts/policy';
import { orderedAnswers } from '@sacty/domain/job';
import { lastExchange, target } from '@sacty/domain/task';

import { draftHead, draftUrl, stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { base, change, createHandover, criterion, edit, only, pass, responses } from './support.js';

const carrying = { ...stock, carry_corrections: true };
const amended = '負の数を表示しない';

function occurrences(text: string | undefined, part: string): number {
  return (text ?? '').split(part).length - 1;
}

/** The words of the person, each with the question or the heading that it is read with. */
function said({ input }: Request): string[][] {
  return orderedAnswers(input.answers).map(({ question, answer }) => [question, answer]);
}

test('a paused revision keeps the words and the files of the person under amended criteria', async () => {
  const { act, current, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  const direction = '単位も表示する';
  only(await act({ kind: 'revise', note: direction, revision_paths: ['src/stock.ts'] }), 'implement');
  assert.deepEqual(await act({ kind: 'pause' }), []);

  const author = only(await act({ kind: 'amend', criterion: amended }), 'implement');
  const { input, files } = author;
  assert.equal(input.human_direction, direction);
  assert.deepEqual([input.criteria, input.original_criteria], [[criterion, amended], [criterion]]);
  assert.deepEqual(input.allowed_paths, ['src/stock.ts']);
  assert.deepEqual(files, { ...base, 'src/stock.ts': file('0\n') });

  // The edit settles the direction, but every later role still learns about it.
  const judge = await present(author, '0 個\n');
  const answers = Object.values(judge.input.answers ?? {}).map(({ answer }) => answer);
  assert.deepEqual([judge.input.human_direction, answers], [undefined, [direction]]);
  assert.deepEqual(judge.input.criteria, [criterion, amended]);
  assert.equal((await current()).reworks, 0);
  await reply(judge, pass());
  await act({ kind: 'accept' });
  assert.equal((await current()).state, 'approved');
});

test('a report can leave the version as it is, and a later wish still changes it', async () => {
  const { act, current, observe, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0 個\n'), pass());
  const { candidate: reported } = await current();

  const report = '単位が二重に出ます';
  const author = only(await act({ kind: 'revise', note: report }), 'implement');
  assert.equal(author.input.human_direction, report);
  await reply(author, edit({}, '単位は一度だけ表示されます'));
  const checked = only(await observe(), 'decide');
  // The words reach the decision as they were sent, and not as an order or a condition.
  const heading = '修正の依頼';
  assert.deepEqual(said(checked), [[heading, report]]);
  assert.deepEqual(checked.input.criteria, [criterion]);
  assert.match(checked.input.author_note ?? '', /変更しなかった理由「単位は一度だけ/);
  await reply(checked, pass());
  const kept = await current();
  assert.deepEqual([kept.state, kept.reworks, kept.candidate?.digest], ['ready', 0, reported?.digest]);

  const wish = '単位は付けない';
  const revising = only(await act({ kind: 'revise', note: wish }), 'implement');
  const incomplete = await present(revising, '0（個）\n');
  const fix: Correction = {
    refs: [],
    basis: 'explicit',
    source: wish,
    example: '数の後に単位が残る',
    expected: '数だけを表示する',
  };
  // The next author no longer has a direction of its own, but still reads both notes.
  const repairing = only(await reply(incomplete, change(fix)), 'implement');
  assert.equal(repairing.input.human_direction, undefined);
  assert.deepEqual(said(repairing), [
    [heading, report],
    [heading, wish],
  ]);
  await reply(await present(repairing, '0\n'), pass());
  const done = await current();
  assert.deepEqual([done.state, done.reworks], ['ready', 1]);
});

test('a published version that a revision leaves as it is stays in its pull request', async () => {
  const { act, config, current, observe, present, reply, start } = createHandover();
  config.pr_first = ['example/stock'];
  await reply(await present(only(await start({ pr_first: true }), 'implement'), '0\n'), pass());
  await act({ kind: 'publish' });
  const { candidate, ...first } = await current();
  assert.deepEqual([first.state, first.published_url, first.pr_head], ['published', draftUrl, draftHead]);
  assert.equal(first.pr_previous, undefined);

  // The author goes on from the whole published change.
  const author = only(await act({ kind: 'revise', note: '単位も表示する' }), 'implement');
  assert.deepEqual(author.files, { ...base, 'src/stock.ts': file('0\n') });
  await reply(author, edit({}, '単位は一覧の見出しにあります'));
  await reply(only(await observe(), 'decide'), pass());
  const kept = await current();
  assert.deepEqual([kept.state, kept.candidate?.digest], ['ready', candidate?.digest]);
  assert.deepEqual([kept.pr_previous, kept.pr_head], [draftHead, undefined]);

  // GitHub needs no other commit for the same content, so its commit stays the published one.
  await act({ kind: 'publish' });
  const again = await current();
  assert.deepEqual([again.state, again.published_url], ['published', draftUrl]);
  assert.deepEqual([again.pr_previous, again.pr_head, again.pr_status], [draftHead, draftHead, 'open']);
});

test('a correction outlasts a failed check until a decision answers it', async () => {
  const { act, current, present, reply, start, verify } = createHandover(carrying);
  const unclear = await present(only(await start(), 'implement'), '0\n');
  const question = '単位は必要ですか';
  await reply(unclear, { judgment: { verdict: 'unsure', action: question, responses: [] } });

  const answer = '個数で表示する';
  const answered = only(await act({ kind: 'answer', note: answer }), 'decide');
  const fix: Correction = {
    refs: [],
    basis: 'explicit',
    source: answer,
    example: '数だけが表示される',
    expected: '数の後に単位を表示する',
  };
  const author = only(await reply(answered, change(fix)), 'implement');
  assert.equal(occurrences(author.input.repair, fix.expected), 1);

  const failure = 'FAIL 在庫 want 0 個';
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0 個\n') })), 'verify');
  const repairing = only(await verify(checking, failure), 'implement');
  assert.match(repairing.input.repair ?? '', /検証 1 が終了コード 1/);
  assert.equal(occurrences(repairing.input.repair, fix.expected), 1);
  assert.equal(repairing.input.evidence?.at(0)?.output, failure);
  const answers = Object.values(repairing.input.answers ?? {});
  assert.deepEqual([answers.length, answers[0].question, answers[0].answer], [1, question, answer]);
  assert.deepEqual(repairing.files['src/stock.ts'], file('0 個\n'));

  const judge = await present(repairing, '在庫 0 個\n');
  const signal = judge.input.reports?.earlier.signals['earlier-1'];
  assert.deepEqual([signal?.file, signal?.line, signal?.impact], ['decision-2', 1, fix.expected]);
  const again = only(await reply(judge, pass()), 'decide');
  assert.match(again.input.repair ?? '', /earlier-1 の採否がありません/);
  await reply(again, pass(responses(again, 'keep')));
  const { state, reworks } = await current();
  assert.deepEqual([state, reworks], ['ready', 2]);
});

test('a direction at the limit orders one implementation, and no automatic repair comes back', async () => {
  const { act, current, reply, start, verify } = createHandover();
  const failure = 'FAIL 在庫 want 0';
  const fail = async (author: Request, text: string): Promise<Request[]> => {
    const checking = await reply(author, edit({ 'src/stock.ts': file(text) }));
    return verify(only(checking, 'verify'), failure);
  };
  const assertStopped = async (): Promise<void> => {
    const { problem, reworks, state } = await current();
    assert.deepEqual([state, problem?.code, reworks], ['blocked', 'rework_limit', 1]);
  };

  const first = only(await start({ max_reworks: 1 }), 'implement');
  const repairing = only(await fail(first, '空\n'), 'implement');
  assert.deepEqual(await fail(repairing, 'なし\n'), []);
  await assertStopped();

  // The failure reaches the author, although the person does not repeat it.
  const note = '指摘のとおりに直してください';
  const author = only(await act({ kind: 'revise', note }), 'implement');
  assert.equal(author.input.human_direction, note);
  assert.match(author.input.repair ?? '', /検証 1 が終了コード 1/);
  assert.equal(author.input.evidence?.at(0)?.output, failure);

  assert.deepEqual(await fail(author, '欠品\n'), []);
  await assertStopped();
});

test('a withdrawn correction is asked about again after an amendment', async () => {
  const { act, current, observe, present, reply, start } = createHandover(carrying);
  const first = await present(only(await start(), 'implement'), '空\n');
  const fix: Correction = {
    refs: [],
    basis: 'explicit',
    source: criterion,
    example: '在庫がないと空と表示される',
    expected: '空の代わりに 0 を表示する',
  };
  const author = only(await reply(first, change(fix)), 'implement');
  const second = await present(author, '0\n');
  await reply(second, pass(responses(second, 'dismiss')));
  assert.equal((await current()).state, 'ready');

  // The checks do not depend on the criteria, so only the opinions are repeated.
  const observers = await act({ kind: 'amend', criterion: amended });
  const lenses = observers.map(({ input }) => input.lens);
  assert.deepEqual(lenses, ['acceptance', 'scope', 'maintenance']);
  const third = only(await observe(), 'decide');
  const signal = third.input.reports?.earlier.signals['earlier-1'];
  assert.equal(signal?.impact, fix.expected);
  assert.match(signal?.uncertainty ?? '', /総合判断 2 で取り下げました。その後に条件が訂正されました。/);
  const { reworks, verifications = [] } = await current();
  assert.deepEqual([reworks, verifications.length], [1, 2]);

  const again = only(await reply(third, pass()), 'decide');
  await reply(again, pass(responses(again, 'dismiss')));
  assert.equal((await current()).state, 'ready');
});

test('an implementation ordered with an amendment runs once, even if nothing has to change', async () => {
  const { act, current, observe, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  const before = await current();

  const author = only(await act({ kind: 'amend', criterion: amended, implement_now: true }), 'implement');
  assert.deepEqual(author.input.criteria, [criterion, amended]);
  assert.match(author.input.human_direction ?? '', /すでに満たす場合は変更せず/);

  // The checks of the same version still apply, but no opinion about the earlier criteria does.
  const observers = await reply(author, edit({}, '負の数は表示されません'));
  const lenses = observers.map(({ input }) => input.lens);
  assert.deepEqual(lenses, ['acceptance', 'scope', 'maintenance']);
  assert.equal((await current()).direct_amendment, undefined);
  const judge = only(await observe(), 'decide');
  assert.deepEqual([judge.input.criteria, judge.input.human_direction], [[criterion, amended], undefined]);
  await reply(judge, pass());
  await act({ kind: 'accept' });

  const { candidate, decisions = [], reworks, state, verifications } = await current();
  assert.deepEqual([state, reworks, decisions.length], ['approved', 0, 2]);
  assert.equal(candidate?.digest, before.candidate?.digest);
  assert.deepEqual(verifications, before.verifications);
});

test('the reply to an amendment is never shown beside the request of a finished revision', async () => {
  const { act, current, events, observe, present, reply, start } = createHandover();
  const exchange = async () => {
    const history = events.map((event, i) => ({ ...event, revision: i + 1, at: 0 }));
    return lastExchange(history, await current());
  };
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  const author = only(await act({ kind: 'revise', note: '単位も表示する' }), 'implement');
  await reply(await present(author, '0 個\n'), pass());
  await act({ kind: 'accept' });
  const settled = await exchange();
  assert.deepEqual([settled?.asked.kind, settled?.latest?.kind], ['revise', 'candidate']);

  const amending = only(await act({ kind: 'amend', criterion: amended, implement_now: true }), 'implement');
  assert.equal(await exchange(), undefined);
  await reply(amending, edit({}, '負の数は表示されません'));
  await reply(only(await observe(), 'decide'), pass());
  assert.equal((await current()).state, 'ready');
  assert.ok(events.some(({ kind }) => kind === 'amend_unchanged'));
  assert.equal(await exchange(), undefined);
});

test('a paused order of an implementation applies to the criteria of the next amendment', async () => {
  const { act, current, observe, present, reply, start } = createHandover();
  await reply(await present(only(await start(), 'implement'), '0\n'), pass());
  only(await act({ kind: 'amend', criterion: amended, implement_now: true }), 'implement');
  assert.deepEqual(await act({ kind: 'pause' }), []);
  const paused = await current();
  assert.deepEqual([paused.state, paused.direct_amendment], ['paused', target(paused)]);

  // Nobody repeats the order, but it still stands.
  const latest = '在庫の単位を表示する';
  const author = only(await act({ kind: 'amend', criterion: latest }), 'implement');
  const ordered = await current();
  assert.equal(ordered.direct_amendment, target(ordered));
  assert.notEqual(ordered.direct_amendment, paused.direct_amendment);
  assert.deepEqual(author.input.criteria, [criterion, amended, latest]);
  assert.match(author.input.human_direction ?? '', /すでに満たす場合は変更せず/);

  // A reply without an edit answers the order, so the same version is observed again.
  const observers = await reply(author, edit({}, '単位は表示されています'));
  const lenses = observers.map(({ input }) => input.lens);
  assert.deepEqual(lenses, ['acceptance', 'scope', 'maintenance']);
  const { candidate, direct_amendment: order, problem } = await current();
  assert.deepEqual([candidate?.digest, order, problem], [paused.candidate?.digest, undefined, undefined]);
  const judge = only(await observe(), 'decide');
  assert.deepEqual(judge.input.criteria, [criterion, amended, latest]);
});

test('one repair receives every failure, and then all checks run again', async () => {
  const checks = [
    ['npm', 'test'],
    ['npm', 'run', 'lint'],
    ['npm', 'run', 'types'],
  ];
  const project = { ...stock, checks, collect_failures: true };
  const { current, observe, reply, start, verify } = createHandover(project);
  const author = only(await start(), 'implement');
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('空\n') })), 'verify');
  assert.equal(checking.collect_failures, true);

  const failures = ['未使用の変数があります', '型が一致しません'];
  const repairing = only(await verify(checking, ...failures), 'implement');
  assert.match(repairing.input.repair ?? '', /検証 2 が終了コード 1 .*検証 3 が終了コード 1 /);
  const evidence = repairing.input.evidence?.map(({ command, exit, output }) => [command, exit, output]);
  assert.deepEqual(evidence, [
    [checks[0], 0, '1 件成功'],
    [checks[1], 1, failures[0]],
    [checks[2], 1, failures[1]],
  ]);

  const repeated = only(await reply(repairing, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  assert.deepEqual([repeated.checks, repeated.collect_failures], [checks, true]);
  await verify(repeated);
  await reply(only(await observe(), 'decide'), pass());
  const { reworks, state, verifications = [] } = await current();
  assert.deepEqual([state, reworks, verifications.length], ['ready', 1, 2]);
});
