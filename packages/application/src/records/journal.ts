import type { Journal, Lookup, Recollection, Task } from '@sacty/contracts/task';

import { confirmShareable, decisionText } from '../decision-source.js';
import { callPort, isApplicationError } from '../errors.js';
import { entries } from '../history.js';
import { confirmTransfer, findStudy } from '../outputs.js';
import type { Dependencies } from '../service.js';

type JournalDependencies = Pick<Dependencies, 'tasks' | 'settings' | 'contexts'>;

/**
 * Searches the records of a task or opens one of them. An opened record also
 * offers what a person can derive from it. The offer is only a hint: the
 * request that follows confirms every permission again.
 */
export async function openJournal(
  deps: JournalDependencies,
  id: string,
  lookup: Lookup,
  signal?: AbortSignal,
): Promise<Journal> {
  const { task } = await deps.tasks.get(id);
  const journal = await entries(deps, task, lookup, signal);
  const [entry] = journal.entries;
  if (!lookup.ref || entry === undefined) return journal;

  const decision = await ifPermitted(() => sharedDecision(deps, task, entry, signal));
  if (decision !== undefined) journal.decision_text = decision;
  const study = await ifPermitted(() => lesson(deps, task, entry, signal));
  if (study !== undefined) {
    journal.study_trial = study.trial;
    journal.study_quote = study.quote;
  }
  return journal;
}

/** The words of a person, if a layer that this task has read still accepts proposals for decisions. */
async function sharedDecision(
  deps: JournalDependencies,
  task: Task,
  entry: Recollection,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const text = decisionText(task, entry);
  const { config } = await confirmShareable(deps, task, signal);
  const layers = await callPort(async () => deps.contexts.layers(config, task.input.context), signal);
  const accepted = layers.some(
    (layer) =>
      layer.decisions === true &&
      layer.write === 'pull_request' &&
      task.context_versions?.some(
        (version) =>
          version.decisions === true &&
          version.name === layer.name &&
          version.github === layer.github &&
          version.ref === layer.ref &&
          (version.directory ?? '') === (layer.directory ?? '') &&
          version.stage === layer.stage,
      ),
  );
  return accepted ? text : undefined;
}

async function lesson(
  deps: JournalDependencies,
  task: Task,
  entry: Recollection,
  signal: AbortSignal | undefined,
): Promise<{ trial: string; quote: string } | undefined> {
  const source = await findStudy(deps, task, entry, signal);
  if (source === undefined) return undefined;
  const { config } = await callPort(() => deps.settings(signal), signal);
  if (!config.defaults.orchestrator) return undefined;
  await confirmTransfer(deps, task, signal);
  return source;
}

/** The record itself stays readable, whatever prevents its use elsewhere. */
async function ifPermitted<T>(offer: () => Promise<T | undefined>): Promise<T | undefined> {
  try {
    return await offer();
  } catch (error) {
    if (isApplicationError(error)) return undefined;
    throw error;
  }
}
