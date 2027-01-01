import type { DecisionRecord, Report, Signal } from '@sacty/contracts/policy';
import { ControllerReport } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';

import type { AdoptedProblem } from '../policy.js';
import {
  adoptedProblems,
  amendmentRevision,
  bindObservation,
  correctionText,
  decisionRef,
  openProblems as unsettled,
  problemRef,
  problemsToAsk,
  problemsToHandOver,
  repairText,
  retractedVersion,
} from '../policy.js';
import { rejectedThrough } from './feedback.js';
import { shorten } from './text.js';
import { target } from './version.js';

/**
 * Whether later decisions answer earlier problems. A setting asks for those of
 * all decisions. Those that led to the repair of a published version always
 * count, because nothing else tells whether that repair has succeeded.
 */
export function answersEarlier({ carry_corrections: carry, pr_repairs: repairs = [] }: Task): boolean {
  return carry === true || repairs.length > 0;
}

/**
 * The problems that a decision or the review of a published version chose to
 * fix and that no valid withdrawal has settled since. Those of the decisions
 * are left out if the task does not carry corrections.
 */
export function openProblems(
  task: Task,
  records: readonly DecisionRecord[] = task.decisions ?? [],
): AdoptedProblem[] {
  if (!answersEarlier(task)) return [];
  const all = adoptedProblems(records, rejectedThrough(task), task.pr_repairs);
  const carried = task.carry_corrections === true ? all : all.filter(({ pull }) => pull !== undefined);
  return unsettled(carried, amendmentRevision(task.amendments));
}

/** Names what has adopted a problem, for a reader. */
function place({ decision, number, pull }: AdoptedProblem): string {
  return `${pull === undefined ? `総合判断 ${decision}` : `公開後レビュー ${pull}`} の修正 ${number}`;
}

function origin(problem: AdoptedProblem, revision: number): string {
  const { digest, rewrite_in: rewriteIn, rewrite, rejected, withdrawn } = problem;
  let text = `${place(problem)}（差分 ${digest.slice(0, 12)}）。今回の差分に残るかは未確認です。`;
  if (rewriteIn > 0) text += `総合判断 ${rewriteIn} の修正 ${rewrite} に書き直しあり。`;
  if (rejected > 0) text += `総合判断 ${rejected} が不採用のため、取り下げは無効です。`;
  else if (withdrawn > 0) text += `総合判断 ${withdrawn} で取り下げました。`;
  if (problem.revision !== revision) text += 'その後に条件が訂正されました。';
  return text;
}

/**
 * Asks the next decision about the open problems. `left` counts those over the
 * limit. Every current judgment is compared with this report again, so a change
 * to its wording or order makes the stored decisions stale.
 */
export function earlierReport(
  task: Task,
  records: readonly DecisionRecord[],
): { report: Report; left: number } | undefined {
  const open = openProblems(task, records);
  if (open.length === 0) return undefined;
  const { asked, left } = problemsToAsk(open);
  const revision = amendmentRevision(task.amendments);
  let summary = `以前の総合判断で修正対象とし、今も有効な取り下げがない問題は ${open.length} 件です。`;
  if (left > 0) summary += `件数の上限のため、残りの ${left} 件は今回の一覧にありません。`;
  const signals = asked.map((problem): Signal => ({
    file: problemRef(problem),
    line: problem.number,
    fact: problem.fix.example,
    impact: problem.fix.expected,
    uncertainty: shorten(`${origin(problem, revision)}根拠\u3000${problem.fix.source}`, 200),
  }));
  return { report: bindObservation({ summary, signals }, ControllerReport.earlier, target(task)), left };
}

/**
 * Reads where a problem was adopted from a signal of the earlier report. The
 * signal cites a decision and one of its corrections, never a file.
 */
export function earlierPosition({ file, line }: Signal): { decision: number; item: number } | undefined {
  const decision = Number(file.slice(file.indexOf('-') + 1));
  if (!Number.isSafeInteger(decision) || decision < 1 || line < 1) return undefined;
  return file === decisionRef(decision) ? { decision, item: line } : undefined;
}

const unasked = '以前の判断で修正対象とした問題のうち';
const repeated = '修正の繰り返し\u3000';

/**
 * The notes on the current version, for the decision that is about to be
 * recorded: the number of problems that it is not asked about, and `recurrence`
 * if it orders a repair again. Those of the previous decision end here, because
 * the same version can be judged again. Those about its checks still apply.
 */
export function decisionNotes(task: Task, recurrence?: string): string[] {
  const earlier = [unasked, repeated];
  const notes = (task.check_notes ?? []).filter((note) => !earlier.some((start) => note.startsWith(start)));
  const left = earlierReport(task, task.decisions ?? [])?.left ?? 0;
  if (left > 0) {
    notes.push(
      `${unasked} ${left} 件は、件数の上限のため今回の総合判断で個別に確認していません。総合判断の履歴を確認してください。`,
    );
  }
  if (recurrence !== undefined) notes.push(`${repeated}${recurrence}`);
  return notes;
}

function heading(problem: AdoptedProblem, included: number): string {
  const { waiting, rejected, rewrite_in: rewriteIn, rewrite } = problem;
  let text = `以前の${place(problem)}`;
  if (waiting !== '') text += '（確認中だった問題。人の指示を優先）';
  else if (rejected > 0) {
    text += `（総合判断 ${rejected} の不採用で取り下げが無効になった問題。人の指示を優先）`;
  }
  if (rewriteIn > 0) {
    const source = rewriteIn === included ? '今回の' : `総合判断 ${rewriteIn} の`;
    text += `（${source}修正 ${rewrite} に書き直しあり）`;
  }
  return text;
}

/**
 * The open problems that an author must keep fixed. If the task does not carry
 * corrections, a decision can still have rewritten a problem of a published
 * version, for example to fit an amendment. That wording belongs to the problem,
 * so the author must not be left with the original alone.
 */
function standingProblems(task: Task, included: number): AdoptedProblem[] {
  const revision = amendmentRevision(task.amendments);
  const standing = problemsToHandOver(openProblems(task), revision, included);
  if (task.carry_corrections === true) return standing;
  const all = adoptedProblems(task.decisions ?? [], rejectedThrough(task), task.pr_repairs);
  const rewrites = all.filter(
    ({ decision, number, pull }) =>
      pull === undefined && standing.some((p) => p.rewrite_in === decision && p.rewrite === number),
  );
  return [...standing, ...problemsToHandOver(rewrites, revision, included)];
}

/**
 * The open problems in their adopted wording, for an author who already
 * receives `repair`. A failed check or the return to an older version must not
 * lose them. Empty if there is nothing to add.
 */
export function standingRepair(task: Task, repair: string): string {
  const records = task.decisions ?? [];
  const last = records.at(-1);
  const repeated = last?.judgment.verdict === 'change' && repair.includes(repairText(last));
  const included = repeated ? records.length : 0;
  const problems = standingProblems(task, included).filter(
    // The first instruction after a review already has the wording of its problems.
    ({ fix, pull }) => pull === undefined || !repair.includes(correctionText(fix)),
  );
  if (problems.length === 0) return '';
  let guide =
    '以前の総合判断で修正対象とし、今も有効な取り下げがない問題です。以前の差分での記録なので、今の作業領域に残っているか、今回の修正で戻らないかを確かめ、必要な結果を満たしてください。以前と同じ直し方にする必要はありません。書き直しがあれば、元の問題例が解消する範囲で新しい文面に合わせます。新しい依頼、人の指示、今回の修正を優先し、両立できなければ理由を summary に書いてください。';
  if ((task.parts ?? []).length > 0) guide += '分担中は、自分の担当に関わるものだけを扱ってください。';
  const items = problems.map((problem) => `${heading(problem, included)}\n${correctionText(problem.fix)}`);
  return `${repair === '' ? '' : '\n'}${[guide, ...items].join('\n')}`;
}

/** Whether every problem found in a version has been withdrawn, so that it may return. */
export function retracted(task: Task, digest: string): boolean {
  if (task.carry_corrections !== true) return false;
  const problems = adoptedProblems(task.decisions ?? [], rejectedThrough(task), task.pr_repairs);
  return retractedVersion(problems, digest, amendmentRevision(task.amendments));
}
