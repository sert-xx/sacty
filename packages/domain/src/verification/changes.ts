import type { Check } from '@sacty/contracts/job';
import type { Report, Signal } from '@sacty/contracts/policy';
import { ControllerReport } from '@sacty/contracts/policy';
import type { Candidate, Task, Verification } from '@sacty/contracts/task';

import { byteLength } from '../job/files.js';
import { lookup } from '../policy/shape.js';
import { bindObservation } from '../policy.js';
import { shorten } from '../task/text.js';
import { target } from '../task/version.js';
import { isTestConfig } from './files.js';
import { orderKey } from './runs.js';
import type { Loss, Suite } from './suites.js';
import { compareSuites, nodeTotals, silent, suites, unlistedTests } from './suites.js';

/** Bounds the list for the reader. The task still keeps every path. */
const maxNames = 128 * 1024;

interface Finding {
  note: string;
  /** Absent if there is nothing that a decision could answer. */
  signal?: Signal;
}

function lossFinding(losses: readonly Loss[], partial: boolean): Finding | undefined {
  const details = losses.map(({ number, before, after, missing, elsewhere }) => {
    const totals = `検証 ${number} の合格ファイル ${before.count}→${after.count}、スキップ ${before.skipped}→${after.skipped}。`;
    if (missing.length === 0) return totals;
    return `${totals}今回の合格一覧にない ${missing.length} 件（うち別の検証で合格 ${elsewhere} 件） ${missing.join('、')}`;
  });
  if (partial) details.push('一覧を取得できない検証があり、そのファイル名は比較できません。');
  if (details.length === 0) return undefined;
  const note = details.join(' ');
  const first = losses.at(0);
  if (first === undefined) return { note };
  const file = losses.flatMap(({ missing }) => missing).at(0);
  return {
    note,
    signal: {
      file: file ?? '検証記録',
      line: file === undefined ? first.number : 1,
      fact: shorten(note, 240),
      impact: '検証が成功していても、変更前のテストや追加したテストが実行対象から外れた可能性があります。',
      uncertainty: '正当な統合・削除・移動か、検査の設定から外れたかを確認してください。',
    },
  };
}

function listNames(names: readonly string[]): string {
  let list = '';
  let size = 0;
  for (const [i, name] of names.entries()) {
    const item = i === 0 ? name : `、${name}`;
    size += byteLength(item);
    if (size > maxNames) return `${list}（残り ${names.length - i} 件は省略。差分を確認してください）`;
    list += item;
  }
  return list;
}

/**
 * The comparison with the base cannot see a new test, or a changed one outside
 * the selected suites. An absent name is never reported as a failure.
 */
function gapFinding(
  { paths, test_indices: indices = [] }: Candidate,
  now: readonly Suite[],
  losses: readonly Loss[],
): Finding | undefined {
  if (silent(now)) return undefined;
  if (indices.some((index) => paths[index] === undefined)) {
    return { note: '変更したテストの記録が不正で、実行状況は不明です。' };
  }
  const changed = indices.map((index) => paths[index]);
  const { missing, partial } = unlistedTests(changed, now, losses);
  if (missing.length === 0) return undefined;
  const note = partial
    ? `一覧が不完全なため、追加・変更したテストの候補 ${missing.length} 件は実行状況が不明です。${listNames(missing)}`
    : `追加・変更したテストのうち、取得した合格一覧にない候補 ${missing.length} 件。${listNames(missing)}`;
  return {
    note,
    signal: {
      file: missing[0],
      line: 1,
      fact: shorten(note, 240),
      impact: '変更したテストが失敗しても、対象外なら検証が通る可能性があります。',
      uncertainty:
        'ファイル名による候補です。別環境用のテストか、同じ動作を確認した記録があるか確認してください。',
    },
  };
}

/** The whole explanation, and the part of it that a decision has to answer. */
export interface TestChanges {
  /** One line for each kind of change. Empty if nothing changed. */
  detail: string;
  signals: Signal[];
}

/** Compares the tests that ran with those of the base and with the changed tests. */
export function testChanges(
  { candidate, environment }: Pick<Task, 'candidate' | 'environment'>,
  checks: readonly Check[],
): TestChanges {
  const now = suites(checks);
  if (candidate === undefined || now === undefined) return { detail: '', signals: [] };
  const baseline = environment?.baseline;
  const base = baseline?.passed === true ? suites(baseline.checks) : undefined;
  const { losses, partial } = compareSuites(base ?? [], now);
  const findings = [lossFinding(losses, partial), gapFinding(candidate, now, losses)].filter(
    (finding) => finding !== undefined,
  );
  return {
    detail: findings.map(({ note }) => note).join('\n'),
    signals: findings.flatMap(({ signal }) => signal ?? []),
  };
}

/**
 * The warnings about the current checks, bound to the current version. It is
 * derived again for every decision and never stored with the observations, so
 * that no warning outlives a new verification. The task must be verified.
 */
export function verificationReport(task: Task): Report | undefined {
  const { signals } = testChanges(task, task.checks ?? []);
  if (signals.length === 0) return undefined;
  const summary =
    (task.candidate?.test_indices ?? []).length > 0
      ? '検査が報告した対象と変更したテストを照合しました。'
      : '変更前後の検査が報告した対象を照合しました。';
  return bindObservation({ summary, signals }, ControllerReport.verification, target(task));
}

function skipNote(number: number, tests: number, skipped: number, prior: number | undefined): string {
  if (tests === 0) return `検証 ${number} の報告はテスト 0 件です。対象の指定を確認してください。`;
  if (prior !== undefined && skipped > prior) {
    return `検証 ${number} のスキップが ${prior} 件から ${skipped} 件に増えました（全 ${tests} 件）。`;
  }
  return skipped > 0 ? `検証 ${number} で ${tests} 件中 ${skipped} 件がスキップされました。` : '';
}

/**
 * Hints about finished checks, with the counts to store for the next
 * comparison. They never replace the exit code or the verified version.
 */
export function checkNotes(
  task: Pick<Task, 'candidate' | 'environment' | 'skip_counts'>,
  checks: readonly Check[],
  order: Verification['check_order'],
): { notes: string[]; skip_counts: Record<string, number> } {
  const { detail } = testChanges(task, checks);
  const notes = detail.split('\n').map((line) => shorten(line, 400));
  const counts: Record<string, number> = { ...task.skip_counts };
  for (const [i, { output }] of checks.entries()) {
    const totals = nodeTotals(output);
    if (totals === undefined) continue;
    const key = String(orderKey(order, i));
    notes.push(skipNote(i + 1, totals.tests, totals.skipped, lookup(counts, key)));
    counts[key] = totals.skipped;
  }
  const configs = (task.candidate?.paths ?? []).filter(isTestConfig);
  if (configs.length > 0) {
    notes.push(
      `検証に影響し得る設定を ${configs.length} 件変更しています。${shorten(configs.join('、'), 160)}`,
    );
  }
  return { notes: notes.filter((note) => note !== ''), skip_counts: counts };
}
