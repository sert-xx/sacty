import { maxChecks } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { CheckRecord, Task, Verification } from '@sacty/contracts/task';

import { validCheck } from '../job.js';
import { lookup } from '../policy/shape.js';
import { amendmentRevision } from '../policy.js';
import { checkRef, withdrawn } from '../task/feedback.js';
import { failureFingerprint } from './checks.js';

type CheckOrder = Verification['check_order'];

/** The registered command at a zero-based position. It keeps its key when its position moves. */
export function orderKey(order: CheckOrder, index: number): number {
  return order?.[index] ?? index;
}

/** The one-based position of a registered command, or zero if it was not selected. */
export function orderNumber(order: CheckOrder, key: number): number {
  if (order === undefined || order.length === 0) return Math.max(0, key + 1);
  return order.indexOf(key) + 1;
}

/** The revision of the last amendment that applied. */
export function conditions({ conditions_revision: revision = 0 }: { conditions_revision?: number }): number {
  return revision;
}

/** Identifies the failure of one check. Undefined if it did not fail, empty if it is not comparable. */
export function failureDiagnostic(run: Verification, number: number): string | undefined {
  if (run.failed === number) return run.diagnostic ?? '';
  return lookup(run.additional_failures ?? {}, String(number));
}

/** Whether an original agrees with everything that the task states about it. */
export function matchesRecord(run: Verification, record: CheckRecord): boolean {
  const { checks } = record;
  if (run.count < 1 || run.count > maxChecks || run.count !== checks.length) return false;
  if (run.digest !== record.digest || run.record_digest !== digest(record)) return false;
  const failures = checks.flatMap((check, i) => (check.exit === 0 ? [] : [i + 1]));
  const others = Object.keys(run.additional_failures ?? {});
  return (
    checks.every((check) => validCheck(check)) &&
    (run.failed ?? 0) === (failures.at(0) ?? 0) &&
    others.length === Math.max(0, failures.length - 1) &&
    failures.every((number) => failureDiagnostic(run, number) === failureFingerprint(checks[number - 1]))
  );
}

/** Whether the checks in the task are the ones that this verification recorded. */
export function describesChecks(run: Verification, { candidate, checks = [], pin_digest }: Task): boolean {
  return (
    candidate !== undefined &&
    run.candidate_id === candidate.id &&
    run.digest === candidate.digest &&
    run.pin_digest === pin_digest &&
    run.record_digest === digest({ digest: run.digest, checks })
  );
}

/** Whether both verifications used the same commands, settings and tools. */
export function sameSetup(a: Verification, b: Verification): boolean {
  return a.pin_digest === b.pin_digest && a.image === b.image;
}

/**
 * The earlier verifications, newest first, whose last command failed and has
 * not run since. Only a run that stopped at its failure leaves commands
 * unreached. The latest run of a command replaces its earlier results.
 */
export function unreachedFailures(task: Task): Verification[] {
  const { verifications = [], amendments } = task;
  const last = verifications.at(-1);
  if (last === undefined || last.failed !== last.count) return [];
  if (!describesChecks(last, task) || conditions(last) !== amendmentRevision(amendments)) return [];
  const seen = new Set<number>();
  const pending: Verification[] = [];
  for (const run of verifications.toReversed()) {
    if (conditions(run) !== conditions(last) || run.count < 1 || run.count > maxChecks) break;
    const key = orderKey(run.check_order, run.count - 1);
    const selected = orderNumber(last.check_order, key) > 0;
    if (run !== last && run.failed === run.count && selected && !seen.has(key)) pending.push(run);
    for (let i = 0; i < run.count; i++) seen.add(orderKey(run.check_order, i));
  }
  return pending.filter((run) => sameSetup(run, last) && !withdrawn(task, checkRef(run.revision, run.count)));
}

/**
 * How a failure relates to earlier results of the same command, by the
 * revisions of those runs. `same` means that both failures are identical.
 */
export type Trend =
  | { change: 'relapsed'; failed: number; passed: number; same: boolean }
  | { change: 'repeated'; failed: number }
  | { change: 'broken'; passed: number };

/**
 * A failing command is not necessarily the same defect, so equal numbers alone
 * never count as a repetition. Undefined for a first failure and for one that
 * differs from the last.
 */
export function failureTrend(task: Task, now: Verification, number: number): Trend | undefined {
  const diagnostic = failureDiagnostic(now, number);
  if (diagnostic === undefined) return undefined;
  const key = orderKey(now.check_order, number - 1);
  let passed: number | undefined;
  for (const run of (task.verifications ?? []).toReversed()) {
    if (conditions(run) !== conditions(now)) break;
    const position = orderNumber(run.check_order, key);
    if (position === 0 || position > run.count || run.digest === now.digest) continue;
    if (withdrawn(task, checkRef(run.revision, position))) continue;
    const before = failureDiagnostic(run, position);
    if (before === undefined) {
      passed ??= run.revision;
      continue;
    }
    const same = before !== '' && before === diagnostic;
    if (passed !== undefined) return { change: 'relapsed', failed: run.revision, passed, same };
    return same ? { change: 'repeated', failed: run.revision } : undefined;
  }
  return passed === undefined ? undefined : { change: 'broken', passed };
}

/** Points out a change without judging it, because the output of a test runner proves no cause. */
function trendNote(number: number, trend: Trend): string {
  const except = '（一部のテスト所要時間を除く）';
  switch (trend.change) {
    case 'relapsed': {
      const note = `検証 ${number} が失敗（r${trend.failed}）から成功（r${trend.passed}）に変わった後、再び失敗しました。`;
      return trend.same ? `${note}前回の失敗と終了コード・出力が一致します${except}。` : note;
    }
    case 'repeated':
      return `別の差分でも検証 ${number} が r${trend.failed} と同じ終了コード・出力で失敗しました${except}。修正方針を見直してください。`;
    case 'broken':
      return `直近の別の差分で成功した検証 ${number}（r${trend.passed}）が失敗しました。直した箇所への影響を確認してください。`;
  }
}

/**
 * Summarizes the checks of the active attempt for the next save of the task.
 * Store them as `{ digest, checks }` with the digest of the candidate, because
 * the summary refers to exactly that record.
 */
export function recordVerification(
  task: Task,
  checks: readonly Check[],
  order: CheckOrder,
): { verification: Verification; notes: string[] } {
  const { active, candidate } = task;
  if (active === undefined || candidate === undefined) throw new Error('検証した版と実行の記録がありません');
  const failures = checks.flatMap((check, i) =>
    check.exit === 0 ? [] : [{ number: i + 1, diagnostic: failureFingerprint(check) }],
  );
  const verification: Verification = {
    id: active.spec.id,
    record_digest: digest({ digest: candidate.digest, checks }),
    image: active.spec.image,
    revision: task.revision + 1,
    candidate_id: candidate.id,
    digest: candidate.digest,
    count: checks.length,
  };
  if (task.pin_digest !== undefined) verification.pin_digest = task.pin_digest;
  const amended = amendmentRevision(task.amendments);
  if (amended > 0) verification.conditions_revision = amended;
  if (order !== undefined && order.length > 0) verification.check_order = [...order];
  const first = failures.at(0);
  if (first !== undefined) {
    verification.failed = first.number;
    if (first.diagnostic !== '') verification.diagnostic = first.diagnostic;
  }
  if (failures.length > 1) {
    verification.additional_failures = Object.fromEntries(
      failures.slice(1).map(({ number, diagnostic }) => [String(number), diagnostic]),
    );
  }
  const notes = failures.flatMap(({ number }) => {
    const trend = failureTrend(task, verification, number);
    return trend === undefined ? [] : [trendNote(number, trend)];
  });
  return { verification, notes };
}
