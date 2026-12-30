import type { Artifact, Detail, Task } from '@sacty/contracts/task';
import { differences, reconsideration, watchedValues } from '@sacty/domain/behavior';
import { compact } from '@sacty/domain/input/fields';
import {
  actions,
  criteria,
  currentHistory,
  currentJudgment,
  decision,
  latest,
  withdrawals,
} from '@sacty/domain/task';

import { decisionNotice } from '../decision-source.js';
import { loadArtifact } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { compareExamples } from './examples.js';
import { describeRevision } from './revised.js';
import { compareSources } from './source-changes.js';
import { findTestEdits } from './test-edits.js';

/** Reads a task with everything that a person needs to judge it. Nothing of it is stored or decided here. */
export async function readDetail(
  deps: Pick<Dependencies, 'tasks' | 'store' | 'settings'>,
  id: string,
  signal?: AbortSignal,
): Promise<Detail> {
  const { task } = await deps.tasks.get(id);
  const events = await deps.store.events(id);
  const artifact = await deliveredArtifact(deps, task, signal);
  const detail = compact<Detail>({
    task,
    // A later event belongs to a state that this answer does not show.
    history: events.filter(({ revision }) => revision <= task.revision),
    actions: actions(task),
    decision: decision(task),
    judgment: currentJudgment(task),
    criteria: some(criteria(task)),
    artifact,
    withdrawn: some(withdrawals(task)),
    comparisons: some(await compareExamples(deps, task)),
    test_edits: some(await findTestEdits(deps, task)),
    revised: await describeRevision(deps, task),
    decision_notice: decisionNotice(task),
    ...measurements(task),
    ...(await compareSources(deps, task, artifact, signal)),
  });
  signal?.throwIfAborted();
  return detail;
}

/** The owner may always read the result. Stopping its use only concerns later tasks. */
async function deliveredArtifact(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  task: Task,
  signal: AbortSignal | undefined,
): Promise<Artifact | undefined> {
  const output = latest(task);
  if (output === undefined || task.state !== 'delivered') return undefined;
  return loadArtifact(deps, task.input.project, output.ref, signal);
}

type Measurements = Pick<
  Detail,
  'behavior_differences' | 'current_behavior_id' | 'watched_values' | 'reconsideration'
>;

function measurements(task: Task): Measurements {
  const changes = (task.behavior ?? []).flatMap((run): [string, string[]][] => {
    const rows = differences(run);
    return run.id === undefined || rows.length === 0 ? [] : [[run.id, rows]];
  });
  const history = currentHistory(task);
  const judgment = currentJudgment(task);
  return {
    behavior_differences: changes.length > 0 ? Object.fromEntries(changes) : undefined,
    current_behavior_id: history?.current.id,
    watched_values: history && some(watchedValues(history)),
    reconsideration: history && judgment && reconsideration(history, judgment),
  };
}

/** An empty list says nothing, so its field is left out. */
function some<T>(items: T[]): T[] | undefined {
  return items.length > 0 ? items : undefined;
}
