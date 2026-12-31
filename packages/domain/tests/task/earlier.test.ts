import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Correction, Signal } from '@sacty/contracts/policy';
import { maxEarlier } from '@sacty/contracts/policy';
import type { Task, Withdrawal } from '@sacty/contracts/task';

import { correctionText, repairText } from '../../src/policy.js';
import {
  checked,
  currentJudgment,
  decisionNotes,
  decisionReports,
  earlierPosition,
  openProblems,
  retracted,
  standingRepair,
  withdrawals,
} from '../../src/task.js';
import type { Decided } from './support.js';
import { decide, fix, newTask, observed, replies, withVersion } from './support.js';

const [a, b, c] = [fix('甲'), fix('乙'), fix('丙', 'earlier-1')];
const amendment = {
  revision: 90,
  number: 1,
  before: '在庫がなければ 0 を表示する',
  after: '在庫がなければ空欄にする',
};

/** The first version was sent back for some problems. The second one waits for a decision. */
function repaired(...corrections: Correction[]): Task {
  const first = withVersion(newTask({ carry_corrections: true }), 'd1');
  return withVersion(decide(first, { verdict: 'change', corrections }), 'd2');
}

function reject(task: Decided, number: number): Decided {
  const revision = task.revision + 1;
  const entry = { revision, ref: `decision-${number}`, mode: 'reject', reason: '根拠がない' } as const;
  return { ...task, revision, feedback: [...(task.feedback ?? []), entry] };
}

const asked = (task: Task): Signal[] => Object.values(decisionReports(task).earlier?.signals ?? {});
const positions = (task: Task): string[] => asked(task).map(({ file, line }) => `${file}:${line}`);

test('an adopted problem stays open until a decision answers it', () => {
  const task = repaired(a, b);
  assert.deepEqual(positions(task), ['decision-1:1', 'decision-1:2']);
  assert.equal(currentJudgment(decide(task)), undefined, 'unanswered');

  const kept = decide(task, { responses: replies('keep', 'dismiss') });
  assert.ok(checked(kept));
  // The current judgment shows what it answered, and the next one asks again.
  assert.deepEqual(positions(kept), ['decision-1:1', 'decision-1:2']);
  assert.deepEqual(positions(withVersion(kept, 'd3')), ['decision-1:1']);
  assert.deepEqual(
    openProblems(kept).map(({ number }) => number),
    [1],
  );
});

test('a decision does not answer its own corrections', () => {
  const task = decide(repaired(a), { verdict: 'change', responses: replies('keep'), corrections: [b] });
  assert.equal(currentJudgment(task)?.verdict, 'change');
  assert.deepEqual(positions(task), ['decision-1:1']);
  assert.deepEqual(positions(withVersion(task, 'd3')), ['decision-1:1', 'decision-2:1']);
});

test('without the setting, earlier problems are neither asked about nor handed over', () => {
  const task: Task = { ...repaired(a), carry_corrections: undefined };
  assert.deepEqual(openProblems(task), []);
  assert.deepEqual(asked(task), []);
  assert.equal(standingRepair(task, ''), '');
  assert.equal(retracted(task, 'd1'), false);
  assert.deepEqual(decisionNotes({ ...task, check_notes: ['記録'] }), ['記録']);
});

test('a problem explains where it came from', () => {
  const [signal] = asked(repaired(a));
  assert.deepEqual(signal, {
    file: 'decision-1',
    line: 1,
    fact: a.example,
    impact: a.expected,
    uncertainty: `総合判断 1 の修正 1（差分 d1）。今回の差分に残るかは未確認です。根拠\u3000${a.source}`,
  });
  const rewritten = decide(repaired(a), { verdict: 'change', responses: replies('fix'), corrections: [c] });
  assert.match(asked(withVersion(rewritten, 'd3'))[0].uncertainty, /総合判断 2 の修正 1 に書き直しあり。/);

  const passed = decide(repaired(a), { responses: replies('dismiss') });
  const amended = observed({ ...passed, amendments: [amendment] });
  assert.match(asked(amended)[0].uncertainty, /総合判断 2 で取り下げました。その後に条件が訂正されました。/);
  const rejected = withVersion(reject(passed, 2), 'd3');
  assert.match(asked(rejected)[0].uncertainty, /総合判断 2 が不採用のため、取り下げは無効です。/);
});

test('problems over the limit are reported and asked about later', () => {
  const many = Array.from({ length: maxEarlier + 2 }, (_, i) => fix(`例${i + 1}`));
  const task = repaired(...many);
  assert.equal(asked(task).length, maxEarlier);
  assert.match(decisionReports(task).earlier.summary, /8 件です。.*残りの 2 件/);
  const notes = decisionNotes({ ...task, check_notes: ['記録'] });
  assert.equal(notes.length, 2);
  assert.match(notes[1], /2 件/);
  assert.deepEqual(decisionNotes({ ...task, check_notes: notes }), notes);

  // What one decision repeats is no longer true of the next one.
  const repeated = decisionNotes({ ...task, check_notes: notes }, '総合判断 1 と同じです。');
  assert.equal(repeated.length, 3);
  assert.match(repeated[2], /総合判断 1 と同じです。$/);
  assert.deepEqual(decisionNotes({ ...task, check_notes: repeated }), notes);

  const answered = decide(task, { responses: replies(...Array<'keep'>(maxEarlier).fill('keep')) });
  assert.deepEqual(positions(withVersion(answered, 'd3')).slice(0, 2), ['decision-1:7', 'decision-1:8']);
});

test('an author receives every open problem once, in its adopted wording', () => {
  const task = decide(repaired(a), { verdict: 'change', responses: replies('fix'), corrections: [c] });
  const own = repairText(task.decisions[1]);
  const added = standingRepair(task, own);
  assert.ok(added.startsWith('\n以前の総合判断で修正対象とし、'));
  assert.ok(added.endsWith(`\n以前の総合判断 1 の修正 1（今回の修正 1 に書き直しあり）\n${correctionText(a)}`));
  assert.equal(added.includes(correctionText(c)), false);

  // After a failed check, the last decision is no longer part of the instructions.
  const all = standingRepair(task, '検証 1 が失敗しました。');
  assert.ok(
    all.includes(`以前の総合判断 1 の修正 1（総合判断 2 の修正 1 に書き直しあり）\n${correctionText(a)}`),
  );
  assert.ok(all.includes(`以前の総合判断 2 の修正 1\n${correctionText(c)}`));
  assert.match(standingRepair({ ...task, parts: [{}, {}] }, ''), /^以前の.*自分の担当に関わるものだけ/);

  // A decision under other criteria does not bind the author.
  assert.equal(standingRepair({ ...task, amendments: [amendment] }, ''), '');
});

test('an open question reaches the author only if it still needs work', () => {
  const task = repaired(a);
  const waiting = decide(task, { verdict: 'unsure', responses: replies('ask') });
  assert.match(standingRepair(waiting, ''), /修正 1（確認中だった問題。人の指示を優先）/);
  const dismissed = decide(task, { verdict: 'unsure', responses: replies('dismiss') });
  assert.equal(standingRepair(dismissed, ''), '');
  assert.equal(openProblems(dismissed).length, 1);
});

test('a version may return once all of its problems were withdrawn', () => {
  const task = decide(repaired(a), { verdict: 'change', corrections: [b], responses: replies('dismiss') });
  assert.ok(retracted(task, 'd1'));
  assert.equal(retracted(task, 'd2'), false);
  assert.equal(retracted({ ...task, amendments: [amendment] }, 'd1'), false);
  const partly = decide(repaired(a, b), { responses: replies('dismiss', 'keep') });
  assert.equal(retracted(partly, 'd1'), false);
});

test('the approval shows every withdrawal behind the current judgment', () => {
  const second = decide(repaired(a), { verdict: 'change', corrections: [b], responses: replies('dismiss') });
  const task = decide(withVersion(second, 'd3'), { responses: replies('dismiss') });
  const shown = ({ basis, source, example, expected }: Correction): Partial<Withdrawal> => {
    return { basis, source, example, expected, reason: 'dismissの理由' };
  };
  assert.deepEqual(withdrawals(task), [
    { ...shown(b), decision: 3, digest: 'd3', from: 2, item: 1 },
    { ...shown(a), decision: 2, digest: 'd2', from: 1, item: 1 },
  ]);
  assert.deepEqual(withdrawals(withVersion(task, 'd4')), [], 'no current judgment');
  assert.deepEqual(withdrawals(newTask()), []);
});

test('a rejection voids the withdrawals without hiding them', () => {
  const passed = decide(repaired(a), { responses: replies('dismiss') });
  assert.deepEqual(openProblems(passed), []);
  assert.equal(withdrawals(passed)[0].rejected, undefined);

  const rejected = reject(passed, 2);
  assert.ok(checked(rejected));
  assert.deepEqual(decisionReports(rejected), decisionReports(passed));
  assert.equal(withdrawals(rejected)[0].rejected, true);
  assert.equal(openProblems(rejected)[0].rejected, 2);
  assert.match(standingRepair(rejected, ''), /総合判断 2 の不採用で取り下げが無効になった問題/);

  // Lifting the rejection later does not override a newer answer.
  const kept = decide(withVersion(rejected, 'd3'), { responses: replies('keep') });
  const revision = kept.revision + 1;
  const clear = { revision, ref: 'decision-2', mode: 'clear', reason: '別の理由だった' } as const;
  const cleared: Task = { ...kept, revision, feedback: [...(kept.feedback ?? []), clear] };
  assert.ok(checked(cleared));
  assert.deepEqual(withdrawals(cleared), []);
  assert.equal(openProblems(cleared).length, 1);
});

test('a damaged reason of an earlier decision cannot forge another line', () => {
  const shown = (reason: string): string => {
    const responses = [{ ref: 'earlier-1', use: 'dismiss' as const, reason }];
    const second = decide(repaired(a), { verdict: 'change', corrections: [b], responses });
    return withdrawals(decide(withVersion(second, 'd3'), { responses: replies('keep') }))[0].reason;
  };
  assert.equal(shown('例\n合格\u001b[2J\u202e\u2028次'), '例 合格\ufffd[2J\ufffd 次');
  assert.equal([...shown('長'.repeat(5000))].length, 240);
});

test('the position of an earlier problem is not a path', () => {
  const signal: Signal = { file: 'decision-12', line: 3, fact: '', impact: '', uncertainty: '' };
  assert.deepEqual(earlierPosition(signal), { decision: 12, item: 3 });
  for (const file of ['', 'src-2', 'decision-', 'decision-0', 'decision-02', 'decision-1e3', 'decision-2.go']) {
    assert.equal(earlierPosition({ ...signal, file }), undefined, file);
  }
  assert.equal(earlierPosition({ ...signal, line: 0 }), undefined);
});
