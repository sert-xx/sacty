import { RepairBase, SampleStatus } from '@sacty/contracts/job';
import type { DecisionRecord, Judgment } from '@sacty/contracts/policy';
import { ControllerReport, Stage, Verdict } from '@sacty/contracts/policy';
import type { BehaviorRun, Reconsideration, Task } from '@sacty/contracts/task';
import { BehaviorStatus } from '@sacty/contracts/task';

import { amendmentRevision, decisionRef, fixesMeasurement } from '../policy.js';
import { comparable } from './run.js';
import { caption, differences, valueText, visible } from './text.js';
import { measuredFields, movedSince } from './values.js';

const maxWatched = 3;
const measurementRef = `${ControllerReport.comparison}-1`;

/** The measurements of one task and the repairs that were decided on them, each oldest first. */
export interface BehaviorHistory {
  current: BehaviorRun;
  earlier: readonly BehaviorRun[];
  fixes: readonly DecisionRecord[];
}

/**
 * Collects the evidence for the next decision. `current` is the last run, once
 * it was confirmed for the current version. A decision made under other
 * criteria, or whose reference is withdrawn, no longer asks for its repair.
 */
export function behaviorHistory(
  task: Pick<Task, 'behavior' | 'decisions' | 'amendments'>,
  current: BehaviorRun,
  withdrawn: (ref: string) => boolean,
): BehaviorHistory {
  const revision = amendmentRevision(task.amendments);
  const fixes = (task.decisions ?? []).filter(
    ({ conditions_revision: conditions = 0, judgment }, i) =>
      conditions === revision && fixesMeasurement(judgment) && !withdrawn(decisionRef(i + 1)),
  );
  return { current, earlier: (task.behavior ?? []).slice(0, -1), fixes };
}

function decidedOn(record: DecisionRecord, run: BehaviorRun): boolean {
  return record.candidate_id === run.candidate_id && record.digest === run.digest;
}

/**
 * Finds the latest repair that the current measurement does not confirm,
 * because a value did not move, came back or can no longer be read. It does
 * not say whether the problem recurred, was solved or was mistaken. Dropping
 * it takes an explicit retraction.
 */
export function unresolvedOperation({
  current,
  earlier,
  fixes,
}: BehaviorHistory): { run: BehaviorRun; decision: DecisionRecord } | undefined {
  if (current.input === undefined || current.after === undefined) return undefined;
  for (const run of [...earlier].reverse()) {
    if (run.probe_id !== current.probe_id || run.after?.status !== SampleStatus.ok) continue;
    const decision = fixes.findLast(
      (record) => decidedOn(record, run) && !movedSince(current, run, record.judgment.watch),
    );
    if (decision !== undefined) return { run, decision };
  }
  return undefined;
}

/** The evidence for a worker, with the result of the previous candidate for the same operation. */
export function comparisonText({ current, earlier }: BehaviorHistory): string {
  const previous = earlier.at(-1);
  return JSON.stringify({
    operation: current.summary ?? '',
    input: current.input ?? '',
    status: caption(current),
    original: current.before,
    previous_edit: previous?.probe_id === current.probe_id ? previous?.after : undefined,
    candidate: current.after,
  });
}

/** Follows the values that a repair named through every candidate, for display only. */
export function watchedValues({ current, earlier, fixes }: BehaviorHistory): string[] {
  const runs = [...earlier, current].filter(
    ({ probe_id, scope }) => probe_id === current.probe_id && scope === current.scope,
  );
  if (current.input === undefined || runs.length < 2) return [];
  const used = fixes.filter((record) => runs.some((run) => decidedOn(record, run)));
  const keys = [...new Set(used.flatMap(({ judgment }) => judgment.watch ?? []))].sort();
  const series = runs.map((run) => (comparable(run) ? measuredFields(run.after) : undefined));
  const rows = keys.slice(0, maxWatched).map((key) => {
    const steps = series.map((fields) => (fields === undefined ? '不明' : valueText(fields.get(key), 36)));
    return `${visible(key, 64)}\u3000${steps.join(' → ')}`;
  });
  if (keys.length > maxWatched) rows.push(`ほか${keys.length - maxWatched}項目`);
  return rows;
}

/**
 * Shows a retraction next to the earlier decision and both readings. A quoted
 * rule can be genuine and still be irrelevant, so a person sees it before the
 * approval. `judgment` is the current one.
 */
export function reconsideration(history: BehaviorHistory, judgment: Judgment): Reconsideration | undefined {
  const { reconsider: quote = '' } = judgment;
  const unresolved = quote === '' ? undefined : unresolvedOperation(history);
  if (unresolved === undefined) return undefined;
  return {
    previous: reasonOf(unresolved.decision.judgment),
    then: readingText(unresolved.run),
    now: readingText(history.current),
    quote,
    reason: reasonOf(judgment),
  };
}

function reasonOf({ responses, action }: Judgment): string {
  return responses.find(({ ref }) => ref === measurementRef)?.reason ?? action;
}

function readingText(run: BehaviorRun): string {
  if (run.status === BehaviorStatus.unknown || run.status === BehaviorStatus.unstableBase) return caption(run);
  const rows = differences(run);
  return rows.length > 0 ? rows.join(' / ') : `${caption(run)} ${valueText(run.after?.value, 150)}`;
}

type Assignment = Pick<Task, 'revision_paths' | 'merge' | 'work_order' | 'parts' | 'guidance'>;

/** Only a repair of the whole change can start from another version. */
function wholeChange({ revision_paths, merge, work_order, parts, guidance }: Assignment): boolean {
  const limited = (revision_paths ?? []).length > 0 || (parts ?? []).length > 0;
  return !limited && merge === undefined && work_order === undefined && (guidance ?? '') === '';
}

/** The previous run, if a repair can return to its version. */
export function restorableRun({ current, earlier }: BehaviorHistory): BehaviorRun | undefined {
  const previous = earlier.at(-1);
  if (previous?.scope !== current.scope || previous.candidate_id === current.candidate_id) return undefined;
  return previous;
}

/** The versions that the next decision can offer as the start of a repair. */
export function repairBases(
  task: Assignment & Pick<Task, 'reworks' | 'max_reworks'>,
  history: BehaviorHistory,
): RepairBase[] {
  if (!wholeChange(task) || task.reworks >= task.max_reworks) return [RepairBase.current];
  const bases: RepairBase[] = [RepairBase.current, RepairBase.original];
  if (restorableRun(history) !== undefined) bases.push(RepairBase.previous);
  return bases;
}

/**
 * The version that the pending repair starts from, unless it continues with the
 * current candidate. `judgment` is the current one. Sending the work and
 * applying its result must both use this answer.
 */
export function startingPoint(
  task: Assignment & Pick<Task, 'stage' | 'repair' | 'behavior'>,
  judgment: Judgment | undefined,
): Exclude<RepairBase, 'current'> | undefined {
  const measured = (task.behavior ?? []).length > 0;
  if (!measured || task.stage !== Stage.implement || (task.repair ?? '') === '' || !wholeChange(task)) {
    return undefined;
  }
  if (judgment?.verdict !== Verdict.change || judgment.repair_from === RepairBase.current) return undefined;
  return judgment.repair_from;
}
