import type { Environment } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Baseline, EnvironmentImage, Pinned, Preparation, Task } from '@sacty/contracts/task';
import { baselineKey, matchesPreparation, provesBaseline } from '@sacty/domain/project';
import { shorten } from '@sacty/domain/task';

import { ApplicationError, callPort, isApplicationError } from '../errors.js';
import { replacePin } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { problem, type Transition } from '../transitions.js';
import { ifIntact } from '../versions.js';
import type { Turn } from './turn.js';

type PrepareDependencies = Pick<Dependencies, 'tasks' | 'store' | 'images'>;

/**
 * Fixes the image of a queued task, then has the unchanged base checked before
 * the first change. Each call does one of them. Undefined if nothing is left to
 * prepare, so that the next attempt can be reserved.
 *
 * Rejects with `snapshot` if the environment does not belong to the base and
 * the fixed settings of the task.
 */
export async function prepare(
  deps: PrepareDependencies,
  { task, pinned }: Turn,
  signal?: AbortSignal,
): Promise<Transition | undefined> {
  const { environment: preparation, stage, candidate } = task;
  if (preparation === undefined || stage === 'choose') return undefined;
  const { environment } = pinned;
  if (environment === undefined || !matchesPreparation(task, pinned)) throw new ApplicationError('snapshot');
  if (preparation.resolved === undefined) {
    return fixImage(deps, task, preparation, pinned, environment, signal);
  }

  if (stage !== 'implement' || candidate !== undefined) return undefined;
  // Checks that ran under other settings say nothing about the base of this task.
  const key = baselineKey(task, pinned);
  if (preparation.baseline?.key === key) return undefined;
  return checkBase(deps, task, preparation, pinned, key);
}

/** Every later attempt uses exactly this content, even if the name moves on or the process restarts. */
async function fixImage(
  { images }: PrepareDependencies,
  task: Task,
  preparation: Preparation,
  pinned: Pinned,
  environment: Environment,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { backend } = pinned;
  let image: EnvironmentImage;
  try {
    image = await callPort(() => images.resolve(backend, environment, signal), signal);
  } catch (error) {
    // The operator has to provide the image. Nothing else is tried in its place.
    if (!isApplicationError(error, 'external')) throw error;
    return problem(task, { code: 'environment', message: shorten(error.message, 380) });
  }

  const next = structuredClone(task);
  next.environment = { ...preparation, image: image.id, resolved: image, initial: image };
  const pin = replacePin(next, { ...pinned, backend: { ...backend, image: image.id } });
  const detail = `作業環境 ${preparation.name} を固定しました。${preparation.reason}`;
  return { next, change: { event: { kind: 'environment_ready', detail }, objects: [pin] } };
}

async function checkBase(
  deps: PrepareDependencies,
  task: Task,
  preparation: Preparation,
  pinned: Pinned,
  key: string,
): Promise<Transition> {
  const next = structuredClone(task);
  const baseline = await findBaseline(deps, task, pinned, key);
  if (baseline !== undefined) {
    next.environment = { ...preparation, baseline };
    const detail = `同じ基準版・環境・検証に合格した ${baseline.owner} の実行記録を再利用しました`;
    return { next, change: { event: { kind: 'baseline_reused', detail } } };
  }
  next.environment = { ...preparation, checking: true };
  delete next.environment.baseline;
  next.stage = 'verify';
  const detail = '変更前の基準版で必須の検証を実行します';
  return { next, change: { event: { kind: 'baseline_start', detail } } };
}

/** A record that cannot be confirmed is no proof. The checks then simply run again. */
function findBaseline(
  { tasks, store }: PrepareDependencies,
  task: Task,
  pinned: Pinned,
  key: string,
): Promise<Baseline | undefined> {
  return ifIntact(async () => {
    const { task: earlier } = await tasks.get(await store.objectOwner(`baseline/${key}`));
    const proof = earlier.environment?.baseline;
    if (proof === undefined || !provesBaseline(task, pinned, earlier, proof)) return undefined;
    await tasks.confirm(earlier, `baseline/${key}`, digest(proof));
    return proof;
  });
}
