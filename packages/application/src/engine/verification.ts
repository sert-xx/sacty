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
  networkNote,
  preflight,
  unfinishedInspection,
  unprepared,
  unpreparedProblem,
} from '@sacty/domain/project';
import { currentDigest, orchestrated, shorten, target } from '@sacty/domain/task';
import {
  type BaseDoubt,
  checkNotes,
  conflictingPlaces,
  conflictsOnBase,
  doubtOnBase,
  failedChecks,
  failureDiagnostic,
  listConflicts,
  missingPrograms,
  observationSeal,
  placeNotes,
  recordVerification,
  unaffectedFailures,
  versionDoubts,
  versionNotes,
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

type VerificationDependencies = Pick<Dependencies, 'tasks' | 'store' | 'settings' | 'statedVersions'>;

/** The base cannot be judged without its commands. Another attempt in the same image can still work. */
const unstartedBaseline: Readonly<Problem> = {
  code: 'environment',
  message:
    '基準版の検証コマンドを起動できません。同じイメージで再試行できます。イメージを変更した場合は新しく依頼してください。',
};

/** What the operator can do if the image is the cause. Nothing here builds or replaces it. */
const otherImage =
  '作業イメージの道具や依存が足りない場合は、それを入れたイメージを登録してから新しく依頼してください。';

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
  if (unprepared(checks)) {
    return stop(task, unpreparedProblem(task), checkRecord(turn, attempt, redacted(turn, checks)));
  }
  return base ? acceptBaseline(turn, attempt, checks) : acceptChecks(deps, turn, attempt, checks, signal);
}

/** Hands the task to a person without a repair, and keeps what the commands have answered. */
function stop(task: Task, failure: Problem, record: StoredObject): Transition {
  const { next, change } = problem(task, failure);
  return { next, change: { ...change, objects: [record] } };
}

/** The original of the checks on the base or on the current version. */
function checkRecord({ task }: Turn, { spec }: Attempt, checks: Check[]): StoredObject {
  return evidence(`checks/${spec.id}`, { digest: currentDigest(task), checks });
}

/** No record may show the command or the output of an inspection. */
function redacted({ pinned: { project } }: Turn, checks: readonly Check[]): Check[] {
  return checks.map((check, index) => inspectionEvidence(project, index, check) ?? check);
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

/** Says what is known about the failure and what is not. The cause is left to the person. */
function explainDoubt(
  environment: string,
  { number, exit, missing, unconfirmed, conflicts }: BaseDoubt,
): string {
  const outcome = missing
    ? `検証 ${number} がプログラムを見つけられずに終了しました（終了コード ${exit}）。`
    : `検証 ${number} が終了コード ${exit} で失敗しました。`;
  const open =
    unconfirmed.length === 0
      ? ''
      : `作業環境 ${environment} には道具が登録されていないため、調査で分かった次の項目がそろっているかは未確認です: ${shorten(unconfirmed.join('、'), 240)}。ほかの不足もあり得ます。環境の不足か、変更前からの不具合かは判定していません。`;
  const other =
    conflicts.length === 0
      ? ''
      : '登録済みの別の作業環境で条件がそろうなら、その環境を指定して新しく依頼してください。';
  return `変更前の基準版で、${outcome}実装は始めていません。${open}${explainConflicts(environment, conflicts)}変更前の検証の記録を確認してください。${other}作業イメージの道具や依存、または登録した検証が原因なら、登録を直してから新しく依頼してください。直した登録は、この依頼には反映されません。対象のコードが原因で、このまま続ける場合は再試行してください。同じ検証をもう一度実行し、再び失敗しても、変更前からの失敗として記録して先へ進みます。`;
}

/** Shows a contradiction in the registered facts, which need not be the cause of the failure. */
function explainConflicts(environment: string, conflicts: readonly string[]): string {
  if (conflicts.length === 0) return '';
  return `作業環境 ${environment} に登録した道具は、調査で分かった次の条件を満たしません: ${shorten(conflicts.join('、'), 240)}。この失敗の原因かは判定していません。`;
}

/**
 * Keeps the outcome on the base, whatever it is. It never counts as a
 * verification of a change. A program that was not found and tools that nobody
 * has listed first wait for a person, because an implementation could be wasted.
 * A conflict with the listed tools alone is only told, because a defect of the
 * project can fail next to it just as well.
 */
function acceptBaseline(turn: Turn, attempt: Attempt, checks: readonly Check[]): Transition {
  const { task, pinned } = turn;
  const { environment: preparation, input } = task;
  if (preparation === undefined) throw new ApplicationError('snapshot');
  const baseline = checkInput(() => createBaseline(task, pinned, checks));
  const { key, passed } = baseline;

  const next = structuredClone(task);
  next.environment = { ...preparation, baseline };
  const only = input.mode === 'prepare';
  const doubt = doubtOnBase(task, pinned, checks);
  // The checks start without a baseline, so it is only there if a person has seen it and continued.
  const seen = preparation.baseline?.key === key;
  // No implementation follows a preparation, so only a missing program holds it.
  if (doubt !== undefined && !seen && (doubt.missing || !only)) {
    const message = explainDoubt(preparation.name, doubt);
    return stop(next, { code: 'environment', message }, checkRecord(turn, attempt, baseline.checks));
  }
  delete next.environment.checking;
  next.retries = 0;
  if (!only) next.stage = 'implement';
  const event = passed
    ? {
        kind: 'baseline',
        detail: `変更前の基準版で必須の検証に合格しました。${networkNote(pinned.backend)}`,
      }
    : {
        kind: 'baseline-failure',
        detail: `変更前から失敗する検証があります。実装は可能です。納品には変更後の全検証の合格が必要です。${explainConflicts(preparation.name, conflictsOnBase(task, pinned, checks))}`,
      };
  // Later tasks look for the first name only, so they never reuse a failure.
  const record = passed ? evidence(`baseline/${key}`, baseline) : evidence(`baseline-failure/${key}`, baseline);
  return finish(next, only ? 'delivered' : 'queued', event, [record]);
}

async function acceptChecks(
  deps: VerificationDependencies,
  turn: Turn,
  attempt: Attempt,
  returned: readonly Check[],
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { task, pinned } = turn;
  const { project } = pinned;
  const { candidate } = task;
  if (candidate === undefined) throw new ApplicationError('snapshot');
  // The paths of the original select the checks that had to run.
  const { delta } = await currentVersion(deps, task);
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
  // The change can reach other places than those that the environment was chosen for.
  const conflicts = conflictingPlaces(task, pinned);
  const environment = task.environment?.name ?? '';
  const versions = versionNotes(task, pinned, deps.statedVersions?.(delta) ?? []);

  const next = structuredClone(task);
  clearChecks(next);
  next.checks = checks;
  next.check_notes = [
    ...placeNotes(environment, conflicts),
    ...versions,
    ...notes,
    ...trends,
    ...matched.map(matchNote),
  ];
  next.skip_counts = skip_counts;
  next.verifications = [...(next.verifications ?? []), verification];
  next.retries = 0;
  const record = checkRecord(turn, attempt, checks);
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
  // Nothing shows that the image has these programs, so an author might only work around the image.
  const missing = missingPrograms(task, verification, checks);
  if (missing.length > 0) {
    const message = `${failures.join('')}検証 ${missing.join('、')} はプログラムを見つけられませんでした。同じ検証がこのイメージで合格した記録がないため、イメージの不足か変更の誤りかを判定できません。自動修正はしていません。${otherImage}変更が原因の場合は、修正を依頼してください。`;
    return stop(next, { code: 'environment', message }, record);
  }
  // An author can still repair a new failure next to an old one, so only old ones stop the task.
  const unaffected = unaffectedFailures(task, verification, checks).filter(
    (number) => inspected[number - 1] === undefined,
  );
  if (unaffected.length === failed.length) {
    const message = `${failures.join('')}変更前の基準版でも同じ失敗でした（終了コードと、時間を除いた出力が一致）。このイメージで合格した記録もないため、イメージの不足か、まだ直っていない不具合かを判定できません。自動修正はしていません。検証記録を確認してください。${otherImage}コードが原因の場合は、修正を依頼してください。`;
    return stop(next, { code: 'environment', message }, record);
  }
  // An author could only bend the code or its stated version to the environment.
  const doubts = versionDoubts(task, pinned, verification, checks, conflicts);
  if (doubts.length > 0) {
    const message = `${failures.join('')}失敗した検証の対象に必要な版と、環境 ${environment} に登録した版が合いません。${listConflicts(doubts)}。同じ検証がこのイメージで合格した記録もないため、版の違いか変更の誤りかを判定できません。自動修正はしていません。版の違いが原因の場合は、合う環境を指定して新しく依頼してください。変更が原因の場合は、修正を依頼してください。`;
    return stop(next, { code: 'environment', message }, record);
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
  // That the selected checks ran is a fact for the history, not a note to beware of.
  const extra = checks.length - pinned.project.checks.length;
  const selected = extra > 0 ? `（変更箇所に対応する ${extra} 件を含む）` : '';
  const detail = `検証 ${checks.length} 件${selected}がすべて成功しました。${networkNote(pinned.backend)}`;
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
