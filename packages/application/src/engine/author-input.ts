import type { Instructions } from '@sacty/contracts/job';
import type { Task, Verification, Version } from '@sacty/contracts/task';
import { comparisonText } from '@sacty/domain/behavior';
import { fixesMeasurement } from '@sacty/domain/policy';
import { changeChecks } from '@sacty/domain/project';
import {
  canEscalate,
  currentHistory,
  currentJudgment,
  sentBack,
  shorten,
  standingRepair,
  validAssignment,
} from '@sacty/domain/task';
import {
  clearedNotes,
  type EarlierRun,
  previousFailure,
  unreachedFailures,
  unreachedNotes,
  workerEvidence,
} from '@sacty/domain/verification';

import { startingPoint, workingDelta } from '../content.js';
import { ApplicationError } from '../errors.js';
import { recordedChecks } from '../history.js';
import type { Dependencies } from '../service.js';
import { ifIntact } from '../versions.js';
import { agreement, changedTests } from './input.js';
import type { Turn } from './turn.js';

type AuthorDependencies = Pick<Dependencies, 'tasks'>;

const explicitBasis =
  '修正の根拠は依頼の原文と最新の合意です。今の状態を述べただけの報告は、引用されていても、その状態にする合意ではありません。下の問題例と必要な結果は、統括がその条件を当てはめたものです。依頼や条件に実際に反する不具合は必ず直します。例に合わせた結果、同じ条件で使う別の操作やその続きが成立しなくなる場合は、原文から範囲を取り直してください。例に付け加えられた制約や拡張は、根拠と両立するものだけを採用します。';
const brokenBase =
  '変更前の基準版でも次の検証は失敗しています。依頼との関係を確認し、必要な範囲に限定してください。これは原本の記録で、差分後の証拠にはなりません。作業環境の道具や依存の不足が原因なら、検証やテストの削除、代用品で避けず、足りないものを summary に書いてください。';
const selectedFiles =
  '今回の修正先は allowed_paths に列挙したファイルだけです。前回の差分にある他の変更はそのまま保持してください。';

/**
 * What an author receives, or the orchestrator that divides the rest of the
 * work again. Of the opinions, only what a decision has adopted gets here.
 */
export async function authorInput(
  deps: AuthorDependencies,
  turn: Turn,
  version: Version | undefined,
): Promise<Instructions> {
  const { task } = turn;
  const { active, merge, parts = [], revision_paths: selected = [], work_order } = task;
  const input: Instructions = {
    ...agreement(task),
    work_order,
    can_report_dependency: canEscalate(task),
    repair: await repairNotes(deps, turn),
  };
  if (selected.length > 0) input.allowed_paths = selected;
  if (active?.part !== undefined || parts.length > 0) {
    if (!validAssignment(task)) throw new ApplicationError('snapshot');
    input.part = active?.part;
  }
  // Merged work has replaced the files that the patch and the checks describe.
  if (version === undefined || merge !== undefined) return input;
  input.patch = version.patch;
  input.evidence = workerEvidence(task);
  if (task.stage === 'implement') {
    input.test_changes = changedTests(task);
    input.comparison = measuredProblem(task);
  }
  return input;
}

/** The readings, if the repair has to change one of them. */
function measuredProblem(task: Task): string | undefined {
  const judgment = task.repair === undefined ? undefined : currentJudgment(task);
  if (judgment === undefined || !fixesMeasurement(judgment)) return undefined;
  const history = currentHistory(task);
  return history && comparisonText(history);
}

async function repairNotes(deps: AuthorDependencies, turn: Turn): Promise<string | undefined> {
  const { task } = turn;
  const implementing = task.stage === 'implement';
  const notes = [
    implementing ? restartNote(task) : '',
    adoptedRepair(task),
    ...(await earlierFailures(deps, turn)),
    implementing ? baselineNote(task) : '',
    (task.revision_paths ?? []).length > 0 ? selectedFiles : '',
  ].filter((note) => note !== '');
  return notes.length > 0 ? notes.join('\n') : undefined;
}

/** The files may hold another version than the patch and the checks describe. */
function restartNote(task: Task): string {
  const origin = startingPoint(task);
  if (origin === undefined) return '';
  const start = origin === 'original' ? '原版' : '一つ前に比較した候補';
  const note = `統括は${start}からの組み直しを選びました。作業領域はその版に戻しています。patch と検証記録は不採用の直近案のものです。成立していた動作は保ち、合意した依頼すべてを満たしてください。`;
  const previous = origin === 'previous' ? task.behavior?.at(-2) : undefined;
  // Do not suggest handing back a version that a person has sent back.
  if (previous === undefined || task.carry_corrections !== true || sentBack(task, previous.digest)) return note;
  return `${note}その版のままで満たせるなら、変更せずに根拠を summary に書いてください。`;
}

/** The instruction for this attempt, with the adopted problems that must not come back. */
function adoptedRepair(task: Task): string {
  const { active, guidance = '', merge, parts = [], repair = '', stage } = task;
  const retry = parts[(active?.part ?? 0) - 1]?.retry;
  let text = retry === undefined ? repair : `前回の担当分を受理できませんでした。${retry}`;
  const whole = stage === 'implement' && guidance === '' && merge === undefined && parts.length === 0;
  if (whole && text !== '' && appliesExplicitCondition(task)) text = `${explicitBasis}\n${text}`;
  return text + standingRepair(task, text);
}

/** Whether the repair only applies one condition that the person has stated. */
function appliesExplicitCondition(task: Task): boolean {
  const judgment = currentJudgment(task);
  const { corrections = [] } = judgment ?? {};
  return judgment?.verdict === 'change' && corrections.length === 1 && corrections[0].basis === 'explicit';
}

/**
 * Failures of earlier versions under the same settings and dependencies, which
 * the next version must not repeat. They are only context: a record that cannot
 * be confirmed is left out, and the evidence for the current version stays.
 */
async function earlierFailures(deps: AuthorDependencies, { task, pinned }: Turn): Promise<string[]> {
  const unreached = unreachedFailures(task);
  const previous = previousFailure(task);
  if (unreached.length === 0 && previous === undefined) return [];
  const start = { required: changeChecks(task, pinned).checks, delta: await workingDelta(deps, task) };
  const cleared = await intactRuns(deps, task, previous === undefined ? [] : [previous]);
  return [
    unreachedNotes(task, start, await intactRuns(deps, task, unreached)),
    ...cleared.map((run) => clearedNotes(task, start, run)),
  ];
}

async function intactRuns(
  { tasks }: AuthorDependencies,
  task: Task,
  runs: readonly Verification[],
): Promise<EarlierRun[]> {
  const intact: EarlierRun[] = [];
  for (const run of runs) {
    const earlier = await ifIntact(async () => {
      const checks = await recordedChecks({ tasks }, task, run);
      const { delta } = await tasks.read(task, `version/${run.candidate_id}`, run.digest);
      return { run, checks, delta };
    });
    if (earlier !== undefined) intact.push(earlier);
  }
  return intact;
}

function baselineNote({ environment }: Task): string {
  const baseline = environment?.baseline;
  const failed = baseline?.passed === false ? baseline.checks.at(-1) : undefined;
  if (failed === undefined) return '';
  return [brokenBase, failed.command.join(' '), shorten(failed.output, 1200)].join('\n');
}
