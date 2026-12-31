import { referenceFiles, referenceLines } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Problem, Result } from '@sacty/contracts/job';
import type { Object as StoredObject, Store } from '@sacty/contracts/store';
import type { Attempt, Candidate, Task, Version } from '@sacty/contracts/task';
import type { Delta, Diff, Files } from '@sacty/contracts/worktree';
import {
  awaited,
  currentDigest,
  halted,
  lacksCheck,
  orchestrated,
  retracted,
  sentBack,
  target,
  verified,
} from '@sacty/domain/task';
import { testIndices } from '@sacty/domain/verification';
import { apply, compare, deltaPaths, inScope, limitMessage, touchesReserved } from '@sacty/domain/worktree';

import { missingCheck } from '../added-checks.js';
import { type Originals, startingPoint, workingFiles } from '../content.js';
import { ApplicationError, callPort, isApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import { mixedSettings } from '../separation.js';
import type { Dependencies } from '../service.js';
import {
  checkpoint,
  clearChecks,
  clearObservations,
  finish,
  problem,
  type Transition,
} from '../transitions.js';
import type { Turn } from './turn.js';

export type CandidateDependencies = Pick<Dependencies, 'tasks' | 'diff'> & { store: Pick<Store, 'events'> };

/** The reply of an author together with the confirmed originals that it builds on. */
export interface Work extends Readonly<Originals> {
  readonly turn: Turn;
  readonly attempt: Attempt;
  readonly result: Result;
  /** The change of the current candidate, or no change. */
  readonly accepted: Delta;
}

/** The complete change to the base that a reply leads to. */
export interface Proposal {
  delta: Delta;
  summary: string;
  /**
   * `merged` continues a draft of several authors, and `group` is the finished
   * work of a group. A limit of the project stops both, but the draft is kept.
   */
  origin: 'single' | 'merged' | 'group';
}

/**
 * The state to change, with everything that the reply adds besides its edits.
 * Call it after the last check, so that a rejected reply leaves nothing behind.
 */
export function received({ turn, attempt, result, originals }: Work): { next: Task; objects: StoredObject[] } {
  const next = structuredClone(turn.task);
  const objects: StoredObject[] = [];
  if (result.formatting !== undefined && next.environment !== undefined) {
    next.environment.formatting = [...(next.environment.formatting ?? []), result.formatting];
  }
  if (Object.keys(originals).length > 0) {
    next.originals = { ...next.originals, [attempt.spec.id]: digest(originals) };
    objects.push(evidence(`original/${attempt.spec.id}`, originals));
  }
  return { next, objects };
}

/**
 * Why edits exceed what may be changed. The request, the project and the files
 * selected for this revision each have to permit every path. Undefined if they do.
 */
export function scopeProblem(
  { turn, reserved }: Work,
  changes: Delta,
  selected: readonly string[] = turn.task.revision_paths ?? [],
): Problem | undefined {
  const names = deltaPaths(changes);
  if (selected.length > 0 && !names.every((name) => selected.includes(name))) {
    return outOfScope('指定した修正先以外にも変更があったため、前の差分を保持しました。');
  }
  const { allowed_paths: allowed, source_paths: sources } = turn.pinned.project;
  const scopes = [turn.task.input.allowed_paths, allowed, sources];
  const permitted = names.every((name) => scopes.every((scope) => inScope(name, scope)));
  if (permitted && !touchesReserved(changes, reserved)) return undefined;
  return outOfScope('変更できる範囲を外れたファイルがあります。対象を絞ってください。');
}

export function outOfScope(message: string): Problem {
  return { code: 'scope', message };
}

/** Applies the edits of a worker. A rejection names the limit that they exceed, or else `reason`. */
export function applyEdits(
  files: Files,
  changes: Delta,
  reason: string,
): { files: Files } | { problem: Problem } {
  try {
    return { files: apply(files, changes) };
  } catch (error) {
    return { problem: outOfScope(limitMessage(error) || reason) };
  }
}

/** The files that the edits of a single author lead to, if all of them are permitted. */
export async function editedFiles(
  deps: Pick<CandidateDependencies, 'tasks'>,
  work: Work,
): Promise<{ files: Files } | { problem: Problem }> {
  const { turn, result, base, accepted } = work;
  const { task } = turn;
  const { changes = {} } = result;
  const outside = scopeProblem(work, changes);
  if (outside !== undefined) return { problem: outside };

  const current = await workingFiles(deps, task, base);
  const edited = applyEdits(current, changes, '変更のパスとファイルの構成を確認してください。');
  if ('problem' in edited || task.merge === undefined) return edited;
  // The selected files also bind the work that was merged earlier.
  const beyond = scopeProblem(work, compare(restore(base, accepted), edited.files));
  return beyond === undefined ? edited : { problem: beyond };
}

/** Accepts the edits of an author who works on the whole change. */
export async function acceptChange(
  deps: CandidateDependencies,
  work: Work,
  signal?: AbortSignal,
): Promise<Transition> {
  const { turn, result, base } = work;
  const { task } = turn;
  const { changes = {}, summary = '' } = result;
  const merged = task.merge !== undefined;
  // The version chosen as the start of a repair can itself be the answer.
  const restores = task.carry_corrections === true && startingPoint(task) === 'previous';
  if (Object.keys(changes).length === 0 && !merged && !restores) {
    return unchanged(deps, work, summary, '変更がありません。元の条件と修正内容を確認してください。');
  }
  const edited = await editedFiles(deps, work);
  if ('problem' in edited) return problem(task, edited.problem);
  const delta = compare(base, edited.files);
  return adopt(deps, work, { delta, summary, origin: merged ? 'merged' : 'single' }, signal);
}

/**
 * Makes a change the next candidate, which then has to pass every check again.
 * All ways to a new version end here. A rejection keeps the previous candidate.
 */
export async function adopt(
  deps: CandidateDependencies,
  work: Work,
  proposal: Proposal,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task, pinned, settings } = work.turn;
  const { delta, summary, origin } = proposal;
  const stop = (reason: string): Transition => problem(task, withoutEffect(reason, summary));
  const exceed = (message: string): Transition =>
    origin === 'single' ? problem(task, outOfScope(message)) : holdDraft(work, proposal, message);

  // Nothing outside the scope is kept, not even as a draft.
  const outside = scopeProblem(work, delta, []);
  if (outside !== undefined) return problem(task, outside);
  // Only the whole change counts, so that an edit can also take back an earlier one.
  const mixed = mixedSettings(proposal, task, pinned, settings);
  if (mixed !== undefined) return problem(task, outOfScope(mixed));
  const paths = deltaPaths(delta);
  if (paths.length === 0) return stop('基準コミットと同じ内容です。変更は採用していません。');
  const { max_files: maxFiles, max_lines: maxLines } = pinned.project;
  if (maxFiles > 0 && paths.length > maxFiles) {
    return exceed(`変更が${paths.length}ファイルあり、上限の${maxFiles}ファイルを超えています。`);
  }
  const diff = await createDiff(deps, work.base, delta, signal);
  if (typeof diff === 'string') return exceed(diff);
  if (diff.patch === '') return stop('差分を確認できません。変更は採用していません。');
  const lines = diff.added + diff.deleted;
  if (maxLines > 0 && lines > maxLines) {
    return exceed(`変更が${lines}行あり、上限の${maxLines}行を超えています。`);
  }

  const version: Version = { delta, patch: diff.patch };
  const content = digest(version);
  if (content === currentDigest(task)) {
    const reason = '前回と同じ差分です。追加の自動修正は行いません。';
    return unchanged(deps, work, summary, reason, origin === 'group');
  }
  const barred = returnProblem(task, content);
  if (barred !== undefined) return stop(barred);

  const { id } = work.attempt.spec;
  const { next, objects } = received(work);
  const { added, deleted } = diff;
  const candidate: Candidate = { id, digest: content, paths, added, deleted, summary };
  const tests = testIndices(paths, delta);
  if (tests.length > 0) candidate.test_indices = tests;
  if (orchestrated(task)) {
    // The answers keep the words of the person for every later role.
    delete next.guidance;
    next.tried = [...(task.tried ?? []), content];
    if (paths.length > referenceFiles || lines > referenceLines) {
      candidate.size_notice = `${paths.length} ファイル、追加と削除の合計 ${lines} 行。依頼に必要な範囲かを確認します。`;
    }
  }
  next.candidate = candidate;
  delete next.amend_request;
  clearChecks(next);
  settleWork(next, 'verify');
  return finish(next, 'queued', { kind: 'candidate', detail: summary }, [
    ...objects,
    evidence(`version/${id}`, version),
  ]);
}

/** Returns the explanation instead if the change exceeds a limit or gives no valid patch. */
async function createDiff(
  { diff }: CandidateDependencies,
  base: Files,
  delta: Delta,
  signal: AbortSignal | undefined,
): Promise<Diff | string> {
  try {
    return await callPort(() => diff(base, delta, signal), signal);
  } catch (error) {
    if (isApplicationError(error, 'external')) return error.message;
    throw error;
  }
}

/** Why this content may not come back. The rules concern the content, whoever produced it. */
function returnProblem(task: Task, content: string): string | undefined {
  // Not even a direct request lifts a stop.
  if (halted(task, content) !== undefined) {
    return '引き継ぎの停止中か不採用の内容に戻る修正を停止しました。直近の候補を保持しています。その内容でよければ、不採用や参考利用の停止があれば解除し、成果の引き継ぎを再開してから、戻すように修正を依頼してください。';
  }
  // The version last sent back may return for new checks and a new decision. An
  // older one would undo an earlier answer, so only a reply to a person may do that.
  if (
    orchestrated(task) &&
    !awaited(task) &&
    sentBack(task, content) &&
    task.sent_back?.at(-1)?.digest !== content
  ) {
    return '以前に修正を求められた版に戻る自動修正を停止しました。直近の候補を保持しています。その版でよければ、戻すように修正を依頼してください。';
  }
  if (task.tried?.includes(content) === true && !retracted(task, content)) {
    return '以前の差分に戻る修正を停止しました。直近の候補を保持しています。';
  }
  return undefined;
}

/**
 * Handles a reply that leaves the version as it is. It can answer the request of
 * a person, once for each request. The checks of exactly this version still
 * apply, but no earlier judgment does. An automatic repair without an edit stops.
 *
 * `finished` means that a group has completed its merged work. Otherwise a draft
 * that ends at the current version has only lost its edits, which is no answer.
 */
async function unchanged(
  { store }: CandidateDependencies,
  { turn: { task } }: Work,
  summary: string,
  reason: string,
  finished = false,
): Promise<Transition> {
  const { candidate } = task;
  const amended = task.direct_amendment !== undefined && task.direct_amendment === target(task);
  const answers = amended || (awaited(task) && (task.merge === undefined || finished));
  if (candidate === undefined || !verified(task) || !answers) {
    return problem(task, withoutEffect(reason, summary));
  }
  const lacking = amended ? undefined : await lackingCheck(store, task);
  if (!amended && lacking === undefined && halted(task, currentDigest(task)) !== undefined) {
    const stopped =
      '変更がありません。この版は引き継ぎの停止中か不採用のため、確認をやり直しません。この版でよければ、不採用や参考利用の停止があれば解除し、成果の引き継ぎを再開してから、修正を依頼し直してください。';
    return problem(task, withoutEffect(stopped, summary));
  }

  const next = structuredClone(task);
  // The next decision has to weigh the reason, and not only find the same change again.
  next.candidate = { ...candidate, kept: task.revision + 1, reply: summary };
  if (orchestrated(task)) {
    delete next.guidance;
    // A longer list would bar a return that a person asks for.
    next.tried = [candidate.digest];
  }
  if (lacking !== undefined) {
    // Another decision would hear the request but still lack the check.
    settleWork(next, 'decide');
    const reply = `足りない検証「${lacking}」 実装担当の説明「${summary}」`;
    const message = `${missingCheck(task)}修正の依頼や無変更の返答では代用できません。${reply}`;
    next.problem = { code: 'needs_check', message };
    // The history outlives the problem, so it only says what was missing then.
    const detail = `差分は同じです。この返答の時点で${reply}`;
    return finish(next, 'blocked', { kind: 'needs_check', detail });
  }
  settleWork(next, orchestrated(task) ? 'observe' : 'review');
  return finish(
    next,
    'queued',
    amended
      ? { kind: 'amend_unchanged', detail: `差分は同じです。訂正後の条件で確認します。${summary}` }
      : {
          kind: 'revise_unchanged',
          detail: `差分は同じです。記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「${summary}」`,
        },
  );
}

/**
 * The check that the last decision asked for, unless a recheck has followed.
 * Then only a decision on the new evidence is outstanding.
 */
async function lackingCheck(store: CandidateDependencies['store'], task: Task): Promise<string | undefined> {
  if (!lacksCheck(task)) return undefined;
  const events = await store.events(task.id);
  const last = events.findLast(({ kind }) => kind === 'recheck' || kind === 'needs_check');
  return last?.kind === 'recheck' ? undefined : task.decisions?.at(-1)?.judgment.action;
}

/** Ends the implementation. No instruction, division of work or conclusion carries over to the next stage. */
function settleWork(next: Task, stage: Task['stage']): void {
  delete next.parts;
  delete next.merge;
  delete next.work_order;
  delete next.repair;
  delete next.direct_amendment;
  clearObservations(next);
  next.retries = 0;
  next.stage = stage;
}

/** Keeps merged work that only a limit of the project stops, for the next instruction of a person. */
function holdDraft(work: Work, { delta, summary }: Proposal, message: string): Transition {
  const { next, objects } = received(work);
  delete next.parts;
  delete next.work_order;
  const draft = checkpoint(next, work.attempt.spec.id, delta, summary);
  next.problem = outOfScope(message);
  return finish(next, 'blocked', { kind: 'scope', detail: message }, [...objects, draft]);
}

/** The account of the author stays with the stopped attempt. It never becomes an instruction. */
function withoutEffect(reason: string, summary: string): Problem {
  const report = summary.trim();
  return { code: 'unchanged', message: report === '' ? reason : `${reason} 未採用の実装報告「${report}」` };
}

/** Applies a stored change, which has to fit the base that it was made for. */
function restore(base: Files, delta: Delta): Files {
  try {
    return apply(base, delta);
  } catch (error) {
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
}
