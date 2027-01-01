import type { Environment } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Baseline, EnvironmentImage, Pinned, Preparation, Task } from '@sacty/contracts/task';
import {
  baselineKey,
  incompatibility,
  matchesPreparation,
  provesBaseline,
  usesBaseImage,
} from '@sacty/domain/project';
import { shorten } from '@sacty/domain/task';

import { ApplicationError, callPort, isApplicationError } from '../errors.js';
import { replacePin } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { problem, type Transition } from '../transitions.js';
import { ifIntact } from '../versions.js';
import type { Turn } from './turn.js';

type PrepareDependencies = Pick<Dependencies, 'tasks' | 'store' | 'images'>;

const unfixable =
  '基本イメージの内容を固定できません。運用者が、レジストリの @sha256 ダイジェストで登録してから、新しく依頼してください';

/**
 * Fixes the image that a queued task needs next, then has the unchanged base
 * checked before the first change. Each call does one of them. Undefined if
 * nothing is left to prepare, so that the next attempt can be reserved.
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
  if (preparation === undefined || usesBaseImage(task)) return fixBaseImage(deps, task, pinned, signal);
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

/**
 * Fixes the image of the backend for the stages without an environment. The
 * reference stays in the fixed settings, because a permission is about that one.
 * An earlier record that has already run without this evidence simply goes on.
 */
async function fixBaseImage(
  deps: PrepareDependencies,
  task: Task,
  { backend, definition }: Pinned,
  signal: AbortSignal | undefined,
): Promise<Transition | undefined> {
  if (task.base_image !== undefined || task.runs > 0) return undefined;
  if (incompatibility(backend, backend) !== undefined) {
    // Nobody here can tell which content a tag names elsewhere, so nothing is claimed about it.
    // Intake refuses this for a registered project, whose tasks never run without that proof.
    return definition === undefined ? undefined : problem(task, { code: 'environment', message: unfixable });
  }
  const image = await resolveImage(deps, task, backend, backend, describeBase(task, definition), signal);
  if ('next' in image) return image;
  const next = structuredClone(task);
  next.base_image = image;
  const detail = '環境の選択や相談に使う基本イメージを、現在の内容に固定しました';
  return { next, change: { event: { kind: 'base_image', detail } } };
}

/** Only a definition names a base environment, and that name need not be registered. */
function describeBase({ input }: Task, definition: Pinned['definition']): string {
  const backend = `backends の ${input.backend}`;
  if (definition === undefined) return `基本イメージ（運用設定の ${backend}）`;
  const { base_environment: name } = definition.definition;
  return `基本の作業環境 ${name} のイメージ（運用設定の environments。登録がなければ ${backend}）`;
}

/**
 * The operator has to provide a missing image. Nothing else is tried in its place.
 * The subject says where it is registered instead of repeating the reference,
 * which can name a private registry.
 */
async function resolveImage(
  { images }: PrepareDependencies,
  task: Task,
  backend: Pinned['backend'],
  { image }: Pick<Environment, 'image'>,
  subject: string,
  signal: AbortSignal | undefined,
): Promise<EnvironmentImage | Transition> {
  try {
    return await callPort(() => images.resolve(backend, { image }, signal), signal);
  } catch (error) {
    if (!isApplicationError(error, 'external')) throw error;
    const message = `${subject}を準備できません。${error.message}`;
    return problem(task, { code: 'environment', message: shorten(message, 380) });
  }
}

/** Every later attempt uses exactly this content, even if the name moves on or the process restarts. */
async function fixImage(
  deps: PrepareDependencies,
  task: Task,
  preparation: Preparation,
  pinned: Pinned,
  environment: Environment,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { backend } = pinned;
  const subject = `作業環境 ${preparation.name} のイメージ（運用設定の environments）`;
  const image = await resolveImage(deps, task, backend, environment, subject, signal);
  if ('next' in image) return image;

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
