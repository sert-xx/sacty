/**
 * The files that a worker continues from, and the evidence behind them. The
 * task only names them, so every function compares them with their originals and
 * rejects with `snapshot` if one is missing or altered.
 */
import { digest } from '@sacty/contracts/digest';
import type { Entry, Manifest, RepairBase, Result } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';
import type { Delta, File, Files } from '@sacty/contracts/worktree';
import {
  linkedRuns,
  restorableRun,
  resumable,
  startingPoint as chosenStart,
  startRun,
} from '@sacty/domain/behavior';
import { describe } from '@sacty/domain/job';
import { completeReports } from '@sacty/domain/policy';
import { lookup } from '@sacty/domain/policy/shape';
import {
  answersEarlier,
  criteria,
  currentBehavior,
  currentHistory,
  currentJudgment,
  orchestrated,
  shorten,
  target,
  verified,
} from '@sacty/domain/task';
import { apply } from '@sacty/domain/worktree';

import { ApplicationError } from './errors.js';
import { mergeWork, readBase } from './parts.js';
import type { Dependencies } from './service.js';
import { currentVersion } from './versions.js';

export { readBase };

type ContentDependencies = Pick<Dependencies, 'tasks'>;

/** Describes every file that the runtime has fetched. Only a task with a remote source has it. */
export async function readManifest({ tasks }: ContentDependencies, task: Task): Promise<Manifest> {
  const manifest = await tasks.read(task, 'manifest', task.manifest_digest);
  if (manifest.commit !== task.base) throw new ApplicationError('snapshot');
  return manifest;
}

/** What the edits of a reply are based on. */
export interface Originals {
  /** The base, including the originals that came with this reply. */
  base: Files;
  /** Only those that no earlier reply has brought. Store them with the accepted work. */
  originals: Files;
  /** A new file at one of these paths would hide a protected file. */
  reserved: Readonly<Record<string, true>>;
}

/**
 * Confirms the originals of the changed files. Only the runtime has read them
 * if it fetches the source, so it returns each of them with the change. They
 * have to be exactly those that the manifest describes.
 */
export async function takeOriginals(
  deps: ContentDependencies,
  task: Task,
  { reserved_dirs: reserved = {} }: Pick<Pinned, 'reserved_dirs'>,
  { changes = {}, originals: sent = {} }: Pick<Result, 'changes' | 'originals'>,
): Promise<Originals> {
  const base = await readBase(deps, task);
  if (task.remote_source !== true) {
    if (Object.keys(sent).length > 0) {
      throw new ApplicationError('invalid', '依頼していない原本を受信しました');
    }
    return { base, originals: {}, reserved };
  }

  const { entries, reserved_dirs = {} } = await readManifest(deps, task);
  const complete = Object.keys(changes).every((name) => describes(lookup(entries, name), lookup(sent, name)));
  if (!complete || !Object.keys(sent).every((name) => Object.hasOwn(changes, name))) {
    throw new ApplicationError('snapshot');
  }
  const unknown = Object.entries(sent).filter(([name]) => !Object.hasOwn(base, name));
  const originals: Files = Object.fromEntries(unknown);
  return { base: { ...base, ...originals }, originals, reserved: reserved_dirs };
}

/** A new file has neither an entry nor an original. */
function describes(entry: Entry | undefined, file: File | undefined): boolean {
  if (entry === undefined || file === undefined) return entry === undefined && file === undefined;
  return digest(entry) === digest(describe(file));
}

/**
 * The version that the pending repair returns to, if the current judgment has
 * chosen another one than the current candidate.
 */
export function startingPoint(task: Task): Exclude<RepairBase, 'current'> | undefined {
  return chosenStart(task, currentJudgment(task));
}

/**
 * The change to the base that the next worker continues from: the version that a
 * repair returns to, merged work, or the current candidate, in this order.
 * Sending the work and accepting its result must both use this answer.
 */
export async function workingDelta(deps: ContentDependencies, task: Task): Promise<Delta> {
  const origin = startingPoint(task);
  if (origin !== undefined) return repairDelta(deps, task, origin);
  const { merge, candidate } = task;
  if (merge !== undefined) {
    if (!continuesDraft(task)) throw new ApplicationError('snapshot');
    return deps.tasks.read(task, `merge/${merge.id ?? ''}`, merge.digest);
  }
  return candidate === undefined ? {} : (await currentVersion(deps, task)).delta;
}

/** The files that `workingDelta` leads to. To accept a reply, pass the base from `takeOriginals`. */
export async function workingFiles(deps: ContentDependencies, task: Task, base: Files): Promise<Files> {
  const delta = await workingDelta(deps, task);
  try {
    return apply(base, delta);
  } catch (error) {
    // The change fitted this base when it was accepted.
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
}

/** The choice rests on the last decision and on the measurements that it has compared. */
async function repairDelta(
  { tasks }: ContentDependencies,
  task: Task,
  origin: Exclude<RepairBase, 'current'>,
): Promise<Delta> {
  const history = currentHistory(task);
  const decision = task.decisions?.at(-1);
  if (history === undefined || decision === undefined) throw new ApplicationError('snapshot');
  const { current } = history;
  await tasks.confirm(task, `decision/${decision.id}`, digest(decision));
  await tasks.confirm(task, `behavior/${current.id}`, digest(current));
  if (origin === 'original') return {};

  const previous = restorableRun(history);
  if (previous === undefined) throw new ApplicationError('snapshot');
  await tasks.confirm(task, `behavior/${previous.id}`, digest(previous));
  return (await tasks.read(task, `version/${previous.candidate_id}`, previous.digest)).delta;
}

/** Whether merged work can belong to this stage. Only a division of the work leaves any behind. */
function continuesDraft(task: Task): boolean {
  const { stage, work_order, parts = [], schedules = [], auto_planned, brief } = task;
  if (!orchestrated(task) || (stage !== 'implement' && stage !== 'replan')) return false;
  if (work_order !== undefined) return true;
  const divided = auto_planned === true || schedules.length > 0 || brief?.parallel === true;
  return divided && parts.length === 0;
}

/** The finished work of a group. It is unverified and never a version that a person can accept. */
export interface Gathered {
  /** The change to the base, with everything that could be merged. */
  draft: Delta;
  summary: string;
  /** What still has to be resolved. Empty if the work fits together. */
  issue: string;
  /** Two authors contradict each other. Otherwise an issue is a reported dependency. */
  conflict: boolean;
}

/**
 * Merges the finished parts of the current group into the files that all of its
 * authors started from. `reply` is the part that has not been stored yet. An
 * error of a size limit keeps its cause for `limitMessage`.
 */
export async function gather(
  deps: ContentDependencies,
  task: Task,
  base: Files,
  reply?: { id: string; delta: Delta },
): Promise<Gathered> {
  const files = await workingFiles(deps, task, base);
  const results: Delta[] = [];
  const summaries = [task.merge?.summary];
  const issues: (string | undefined)[] = [];
  for (const { id, digest: expected, summary, dependency } of task.parts ?? []) {
    if (id === undefined) continue;
    results.push(id === reply?.id ? reply.delta : await deps.tasks.read(task, `part/${id}`, expected));
    summaries.push(summary);
    issues.push(dependency);
  }
  const { delta: draft, problems } = mergeWork({ base, files }, results);
  issues.push(...problems);
  return {
    draft,
    summary: shorten(summaries.filter(Boolean).join(' / '), 600),
    issue: shorten(issues.filter(Boolean).join(' / '), 1100),
    conflict: problems.length > 0,
  };
}

/**
 * Confirms the comparisons of a task as one unbroken chain that ends at the
 * current version: either finished, or at the step that `measuring` describes.
 * A project without a comparison must not have any.
 */
export async function confirmRuns(
  { tasks }: ContentDependencies,
  task: Task,
  { project: { comparison }, backend }: Pinned,
): Promise<void> {
  const { behavior: runs = [], measuring } = task;
  if (comparison === undefined) {
    if (runs.length > 0 || measuring !== undefined) throw new ApplicationError('snapshot');
    return;
  }
  const comparable = orchestrated(task) && verified(task) && completeReports(task.reports, target(task));
  const current =
    measuring === undefined
      ? currentBehavior(task) !== undefined
      : comparable && resumable(measuring, startRun(task, criteria(task), comparison, backend.image));
  if (!comparable || !current || !linkedRuns(runs)) throw new ApplicationError('snapshot');

  for (const run of runs) await tasks.confirm(task, `behavior/${run.id}`, digest(run));
  // Nothing has been stored for a comparison that is only about to start.
  if (measuring?.id === undefined) return;
  await tasks.confirm(task, `behavior/${measuring.id}`, digest(measuring));
}

/**
 * Confirms every decision and repair whose problems are handed on, with what
 * people noted about the decisions. A release follows the chain back from its
 * last decision instead.
 */
export async function confirmDecisions({ tasks }: ContentDependencies, task: Task): Promise<void> {
  if (!answersEarlier(task)) return;
  const { decisions = [], feedback = [], pr_repairs: repairs = [] } = task;
  for (const record of decisions) await tasks.confirm(task, `decision/${record.id}`, digest(record));
  for (const problem of repairs.flatMap(({ corrections }) => corrections)) {
    await tasks.confirm(task, `pull-repair/${digest(problem)}`, digest(problem));
  }
  for (const note of feedback) {
    if (note.ref.startsWith('decision-')) {
      await tasks.confirm(task, `feedback/${note.revision}`, digest(note));
    }
  }
}
