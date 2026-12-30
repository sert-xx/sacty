import { digest } from '@sacty/contracts/digest';
import type { Check, Problem, Result } from '@sacty/contracts/job';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Attempt, Match, Pinned, Task, Verification } from '@sacty/contracts/task';
import { caption, sampleLabel, withSample } from '@sacty/domain/behavior';
import { completeReports } from '@sacty/domain/policy';
import { lookup } from '@sacty/domain/policy/shape';
import {
  changeChecks,
  createBaseline,
  inspectionEvidence,
  inspectionReport,
  matchesPreparation,
  preflight,
  unfinishedInspection,
  unprepared,
  unpreparedProblem,
} from '@sacty/domain/project';
import { orchestrated, target } from '@sacty/domain/task';
import {
  checkNotes,
  failedChecks,
  failureDiagnostic,
  observationSeal,
  recordVerification,
} from '@sacty/domain/verification';

import { confirmRuns } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { addInspection } from '../outputs.js';
import type { Dependencies } from '../service.js';
import {
  afterObservations,
  clearChecks,
  discardEarly,
  finish,
  problem,
  recordRun,
  type Transition,
} from '../transitions.js';
import { currentVersion } from '../versions.js';
import { watchedFailure } from '../watches.js';
import { repair } from './conclude.js';
import { activeAttempt, type Turn } from './turn.js';

type VerificationDependencies = Pick<Dependencies, 'tasks' | 'store' | 'settings'>;

/** The base cannot be judged without its commands. Another attempt in the same image can still work. */
const unstartedBaseline: Readonly<Problem> = {
  code: 'environment',
  message:
    '基準版の検証コマンドを起動できません。同じイメージで再試行できます。イメージを変更した場合は新しく依頼してください。',
};

/** The failures that end an inspection with a report. It then says that nothing was judged. */
const unfinished: Readonly<Record<string, string>> = {
  timeout: '検査が時間内に終わりませんでした。',
  check_start: '検査の起動または終了を確認できませんでした。',
  check_io: '検査の起動または終了を確認できませんでした。',
};

/**
 * Adopts the result of registered commands: a measurement, an inspection, the
 * checks on the unchanged base or those on the current version. The stored
 * state of the task tells which one was requested, never the result.
 */
export async function acceptVerification(
  deps: VerificationDependencies,
  turn: Turn,
  result: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task } = turn;
  const attempt = confirmSetup(turn);
  if (task.measuring !== undefined) return acceptSample(deps, turn, attempt, result);
  if (task.inspecting === true) return acceptInspection(turn, result);

  const { problem: failure, checks = [] } = result;
  const base = preflight(task);
  if (failure !== undefined) {
    return problem(task, base && failure.code === 'check_start' ? unstartedBaseline : failure);
  }
  // No edit can repair the image, so this must not use up a repair.
  if (unprepared(checks)) return problem(task, unpreparedProblem(task));
  return base ? acceptBaseline(turn, checks) : acceptChecks(deps, turn, attempt, checks, signal);
}

/** What ran in another image, or for another base, is no evidence under the settings of the task. */
function confirmSetup({ task, pinned }: Turn): Attempt {
  const attempt = activeAttempt(task);
  const prepared = task.environment === undefined || matchesPreparation(task, pinned);
  if (!prepared || attempt.spec.image !== pinned.backend.image) throw new ApplicationError('snapshot');
  return attempt;
}

async function acceptSample(
  { tasks }: VerificationDependencies,
  { task, pinned }: Turn,
  { spec }: Attempt,
  { problem: failure, sample }: Result,
): Promise<Transition> {
  if (failure !== undefined) return problem(task, failure);
  const { measuring, behavior = [] } = task;
  const { comparison } = pinned.project;
  if (measuring === undefined || comparison === undefined) throw new ApplicationError('snapshot');
  await confirmRuns({ tasks }, task, pinned);

  const run = checkInput(() => withSample(measuring, spec.id, comparison.command, sample, behavior));
  if (run.status === undefined && run.before !== undefined) {
    const detail = `変更前の版で操作を試しました。${sampleLabel(run.before)}`;
    return recordRun(task, run, { kind: 'measured_base', detail });
  }
  return recordRun(task, run, { kind: 'measured', detail: caption(run) });
}

/** Ends the task with a report. Neither the commands nor their output go any further. */
function acceptInspection({ task, pinned }: Turn, { problem: failure, checks = [] }: Result): Transition {
  // An inspection describes the base. With a change, it would have seen other files.
  if (task.candidate !== undefined) throw new ApplicationError('snapshot');
  const reason = failure && lookup(unfinished, failure.code);
  if (failure !== undefined && reason === undefined) return problem(task, failure);

  const { project } = pinned;
  const report = checkInput(() =>
    reason === undefined ? inspectionReport(project, checks) : unfinishedInspection(project, reason),
  );
  const next = structuredClone(task);
  const artifact = addInspection(next, report);
  next.stage = 'respond';
  next.retries = 0;
  delete next.inspecting;
  return finish(next, 'delivered', { kind: 'inspected', detail: report.summary }, [artifact]);
}

/** Keeps the outcome on the base, whatever it is. It never counts as a verification of a change. */
function acceptBaseline({ task, pinned }: Turn, checks: readonly Check[]): Transition {
  const { environment: preparation, input } = task;
  if (preparation === undefined) throw new ApplicationError('snapshot');
  const baseline = checkInput(() => createBaseline(task, pinned, checks));
  const { key, passed } = baseline;

  const next = structuredClone(task);
  next.environment = { ...preparation, baseline };
  delete next.environment.checking;
  next.retries = 0;
  const only = input.mode === 'prepare';
  if (!only) next.stage = 'implement';
  const event = passed
    ? { kind: 'baseline', detail: '変更前の基準版で必須の検証に合格しました' }
    : {
        kind: 'baseline-failure',
        detail: '変更前から失敗する検証があります。実装は可能です。納品には変更後の全検証の合格が必要です。',
      };
  // Later tasks look for the first name only, so they never reuse a failure.
  const record = passed ? evidence(`baseline/${key}`, baseline) : evidence(`baseline-failure/${key}`, baseline);
  return finish(next, only ? 'delivered' : 'queued', event, [record]);
}

async function acceptChecks(
  deps: VerificationDependencies,
  turn: Turn,
  { spec }: Attempt,
  returned: readonly Check[],
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { task, pinned } = turn;
  const { project } = pinned;
  const { candidate } = task;
  if (candidate === undefined) throw new ApplicationError('snapshot');
  // The paths of the original select the checks that had to run.
  await currentVersion(deps, task);
  const { checks: required, order } = changeChecks(task, pinned);
  const failed = checkInput(() => failedChecks(required, returned, project.collect_failures === true));

  // The task, its seal, the record and every later stage get the same redacted checks.
  const inspected = returned.map((check, i) => inspectionEvidence(project, i, check));
  const checks = returned.map((check, i) => inspected[i] ?? check);
  const { notes, skip_counts } = checkNotes(task, checks, order);
  const { verification, notes: trends } = recordVerification(task, checks, order);
  const matches = await matchFailures(deps, turn, verification, failed, signal);
  const matched = Object.keys(matches);
  if (matched.length > 0) verification.matches = matches;
  const extra = checks.length - project.checks.length;
  if (extra > 0) notes.push(`変更箇所に対応する登録済みの検証 ${extra} 件を実行しました。`);

  const next = structuredClone(task);
  clearChecks(next);
  next.checks = checks;
  next.check_notes = [...notes, ...trends, ...matched.map(matchNote)];
  next.skip_counts = skip_counts;
  next.verifications = [...(next.verifications ?? []), verification];
  next.retries = 0;
  const record = evidence(`checks/${spec.id}`, { digest: candidate.digest, checks });
  if (failed.length === 0) return pass(next, candidate.digest, checks, pinned, record);

  discardEarly(next);
  const failures = failed.map(
    (number) => `検証 ${number} が終了コード ${checks[number - 1].exit} で失敗しました。`,
  );
  // An inspection that did not work found nothing that an author could repair.
  const broken = failed.find((number) => inspected[number - 1] !== undefined && checks[number - 1].exit > 1);
  if (broken !== undefined) {
    const all = failures.length > 1 ? failures.join('') : '';
    const message = `検証 ${broken} の点検を実行できませんでした。${all}検査環境と差分を確認し、必要な修正後に再試行してください。`;
    next.problem = { code: 'inspection_unavailable', message };
    return finish(next, 'blocked', { kind: 'inspection_unavailable', detail: message }, [record]);
  }
  // The matches stay out of the instruction, because they belong to another task.
  const detail = [...trends, ...failures, '検証記録の失敗箇所をすべて確認し、まとめて修正してください。'].join(
    '',
  );
  return repair(deps, next, pinned, detail, record, signal);
}

function pass(next: Task, version: string, checks: Check[], pinned: Pinned, record: StoredObject): Transition {
  next.checked = version;
  next.stage = 'review';
  if (orchestrated(next)) {
    next.check_seal = digest(checks);
    next.stage = 'observe';
    // Early reports only stand if their observers received exactly what applies now.
    const seal = observationSeal(next, pinned);
    if (seal === undefined || seal !== next.observation_seal) {
      delete next.reports;
      delete next.observation_seal;
    }
    if (completeReports(next.reports, target(next))) afterObservations(next, pinned);
  }
  const detail = `検証 ${checks.length} 件がすべて成功しました。`;
  return finish(next, 'queued', { kind: 'verified', detail }, [record]);
}

/**
 * Links the failures, by their number, to equal ones that a person watches in
 * other tasks. A link is only a hint for people. It neither excuses a failure
 * nor replaces what the history of this task says about it.
 */
async function matchFailures(
  deps: VerificationDependencies,
  { task, pinned }: Turn,
  run: Verification,
  failed: readonly number[],
  signal: AbortSignal | undefined,
): Promise<Record<string, Match>> {
  const matches: Record<string, Match> = {};
  for (const number of failed) {
    const diagnostic = failureDiagnostic(run, number) ?? '';
    const match = await watchedFailure(deps, task, pinned, diagnostic, signal);
    if (match !== undefined) matches[String(number)] = match;
  }
  return matches;
}

function matchNote(number: string): string {
  return `検証 ${number} は別の依頼で追跡中の失敗とコマンド・終了コード・出力が一致しました（一部のテスト所要時間を除く）。原因は未確認です。`;
}
