import { choices as staffingChoices } from '../decisions/staffing.js';
import { sameRepository } from '@sacty/contracts/git-url';
import type { Artifact, CostSummary, Detail, Task } from '@sacty/contracts/task';
import { differences, reconsideration, watchedValues } from '@sacty/domain/behavior';
import { compact } from '@sacty/domain/input/fields';
import { costSummary } from '@sacty/domain/pricing';
import {
  actions,
  attribute,
  criteria,
  currentHistory,
  currentJudgment,
  decision,
  lastExchange,
  latest,
  withdrawals,
} from '@sacty/domain/task';

import { developmentKind } from '@sacty/domain/task/development';

import { view as bundleView } from '../bundles/read.js';
import { currentRisk } from '@sacty/domain/reviews/risk';
import { reviewPacket } from '../reviews/round.js';
import { decisionNotice } from '../decision-source.js';
import { callPort, isApplicationError } from '../errors.js';
import { loadArtifact } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { compareExamples } from './examples.js';
import { pullPosts } from './pull-posts.js';
import { describeRevision } from './revised.js';
import { compareSources } from './source-changes.js';
import { standingOf } from './standing.js';
import { findTestEdits } from './test-edits.js';

/** Reads a task with everything that a person needs to judge it. Nothing of it is stored or decided here. */
export async function readDetail(
  deps: Pick<Dependencies, 'tasks' | 'store' | 'settings' | 'now'>,
  id: string,
  signal?: AbortSignal,
): Promise<Detail> {
  const { task } = await deps.tasks.get(id);
  const events = await deps.store.events(id);
  const artifact = await deliveredArtifact(deps, task, signal);
  // A later event belongs to a state that this answer does not show.
  const history = attribute(
    events.filter(({ revision }) => revision <= task.revision),
    task,
  );
  const detail = compact<Detail>({
    task,
    history,
    coordination: await bundleView(deps, task),
    staffing: await staffingChoices(deps, task, signal),
    actions: actions(task),
    develop: developmentKind(task),
    standing: standingOf(task, deps.now()),
    decision: decision(task),
    judgment: currentJudgment(task),
    criteria: some(criteria(task)),
    artifact,
    page_registration: await equivalentPageRegistration(deps, task, signal),
    withdrawn: some(withdrawals(task)),
    comparisons: some(await compareExamples(deps, task)),
    test_edits: some(await findTestEdits(deps, task)),
    exchange: lastExchange(history, task),
    pull_posts: pullPosts(task),
    source_edit:
      task.origin || task.input.issue
        ? (await deps.store.registers?.read('drift', id))?.body.change
        : undefined,
    current_risk: currentRisk(task),
    review_comments: task.external_review ? some((await reviewPacket(deps.tasks, task)).comments) : undefined,
    revised: await describeRevision(deps, task),
    decision_notice: decisionNotice(task),
    cost: await costOf(deps, task, signal),
    ...measurements(task),
    ...(await compareSources(deps, task, artifact, signal)),
  });
  signal?.throwIfAborted();
  return detail;
}

/** The browser must not guess whether different Git URLs still describe the same registered project. */
async function equivalentPageRegistration(
  { settings }: Pick<Dependencies, 'settings'>,
  task: Task,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!task.definition || task.state !== 'delivered' || latest(task)?.kind !== 'page') return undefined;
  try {
    const { config } = await callPort(() => settings(signal), signal);
    const url = config.registrations?.[task.input.project];
    return url && url !== task.definition.url && sameRepository(task.definition.url, url) ? url : undefined;
  } catch (error) {
    if (isApplicationError(error)) return undefined;
    throw error;
  }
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

/** Adds up the stored amounts. Of the settings, it only shows where the built-in prices come from. */
async function costOf(
  { settings }: Pick<Dependencies, 'settings'>,
  { attempts }: Task,
  signal: AbortSignal | undefined,
): Promise<CostSummary | undefined> {
  if (attempts === undefined) return undefined;
  if (attempts.every(({ usage }) => usage.edition === undefined)) return costSummary(attempts);
  try {
    const { config } = await callPort(() => settings(signal), signal);
    return costSummary(attempts, config.pricing?.sources);
  } catch (error) {
    // The amounts do not depend on the settings in force.
    if (isApplicationError(error)) return costSummary(attempts);
    throw error;
  }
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
