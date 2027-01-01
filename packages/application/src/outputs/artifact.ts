import { canonicalJson } from '@sacty/contracts/json';
import { isStoreError } from '@sacty/contracts/store';
import type { Artifact, Output, OutputKind, Recollection, Task } from '@sacty/contracts/task';
import { decisionRef, deliverableKind } from '@sacty/domain/policy';

import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';

export type OutputDependencies = Pick<Dependencies, 'tasks'>;

/**
 * Why somebody relies on an output. A person can stop every further `use` of it. That
 * does not undo what is already published, so a `look` at that goes on. Both need the
 * permission of the operator and the unchanged originals.
 */
export type Purpose = 'use' | 'look';

/** An output together with the task that delivered it. */
export interface FoundOutput {
  stored: StoredTask;
  output: Output;
}

/**
 * Finds a delivered output by its exact reference. An empty project accepts
 * any. Without such an output, it rejects with `missing`: a person can correct
 * a reference, but one that a task already relies on can only have been lost.
 */
export async function findOutput(
  { tasks }: OutputDependencies,
  project: string,
  ref: string,
  missing: 'reference' | 'snapshot' = 'reference',
): Promise<FoundOutput> {
  let stored: StoredTask;
  try {
    stored = await tasks.get(ref.split('@', 1)[0]);
  } catch (error) {
    if (isStoreError(error, 'not_found')) throw new ApplicationError(missing);
    if (isStoreError(error, 'damaged')) throw new ApplicationError('snapshot', undefined, { cause: error });
    throw error;
  }
  const { outputs = [], input } = stored.task;
  const output = outputs.find((candidate) => candidate.ref === ref);
  if (output === undefined || (project !== '' && input.project !== project)) {
    throw new ApplicationError(missing);
  }
  return { stored, output };
}

/**
 * Reads what a task delivered. Rejects with `snapshot` unless the artifact and,
 * for a trial, its version and its evidence are still the original ones.
 */
export async function readArtifact(
  { tasks }: OutputDependencies,
  task: Task,
  output: Output,
): Promise<Artifact> {
  const artifact = await tasks.read(task, `artifact/${output.ref}`, output.digest);
  const { ref, base, trial, from = [] } = artifact;
  const { from: requested = [] } = task.input;
  const origin = task.development?.origins.find((item) => item.refs.includes(output.ref));
  if (
    ref !== output.ref ||
    base !== (origin?.base ?? task.base) ||
    artifactKind(artifact) !== output.kind ||
    canonicalJson(from) !== canonicalJson(requested)
  ) {
    throw new ApplicationError('snapshot');
  }
  if (trial !== undefined) {
    await tasks.confirm(task, `version/${trial.candidate}`, trial.digest);
    await tasks.confirm(task, trial.record, trial.record_digest);
  }
  return artifact;
}

/**
 * The historical view for the owner. It also opens an output that must not be
 * used elsewhere. Call `resolveReferences` or `checkSources` before any use.
 */
export async function loadArtifact(
  deps: OutputDependencies,
  project: string,
  ref: string,
  signal?: AbortSignal,
): Promise<Artifact> {
  const { stored, output } = await findOutput(deps, project, ref);
  signal?.throwIfAborted();
  return readArtifact(deps, stored.task, output);
}

/**
 * The trial that was delivered with exactly this decision or check. Undefined
 * for an intermediate result, which has none.
 */
export async function recordedTrial(
  deps: OutputDependencies,
  task: Task,
  entry: Pick<Recollection, 'kind' | 'ref' | 'revision'>,
  signal?: AbortSignal,
): Promise<Output | undefined> {
  const record = recordName(task, entry);
  for (const output of task.outputs ?? []) {
    if (output.kind !== 'trial') continue;
    // A failed check ends the work in the same save.
    if (entry.kind === 'check' && output.ref !== `${task.id}@${entry.revision}`) continue;
    signal?.throwIfAborted();
    const { trial } = await readArtifact(deps, task, output);
    if (trial?.record === record) return output;
  }
  return undefined;
}

function recordName(
  { decisions = [], verifications = [] }: Task,
  { kind, ref, revision }: Pick<Recollection, 'kind' | 'ref' | 'revision'>,
): string {
  if (kind === 'decision') {
    const decision = decisions.find((_, i) => decisionRef(i + 1) === ref);
    if (decision !== undefined) return `decision/${decision.id}`;
  } else if (kind === 'check') {
    const run = verifications.find((verification) => verification.revision === revision);
    if (run !== undefined) return `checks/${run.id}`;
  }
  throw new ApplicationError('snapshot');
}

export function artifactKind({ trial, content }: Pick<Artifact, 'trial' | 'content'>): OutputKind {
  return trial === undefined ? deliverableKind(content) : 'trial';
}

/** Whether readers outside the development must not see the original text. */
export function isInternal({ internal, inspection }: Artifact): boolean {
  return internal === true || inspection !== undefined;
}
