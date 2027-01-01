import type { Project } from '@sacty/contracts/config';
import { maxRequest, type Answer, type InstructionMode, type Reference } from '@sacty/contracts/job';
import type { Artifact, Output, Task } from '@sacty/contracts/task';
import { coversInspections, registeredUrl, settingsProject, sourceWithdrawal } from '@sacty/domain/project';
import { stoppedProposal } from '@sacty/domain/task/development';

import { ApplicationError, callPort, checkInput } from '../errors.js';
import type { Settings } from '../ports.js';
import type { Dependencies } from '../service.js';
import { findOutput, isInternal, readArtifact, type OutputDependencies, type Purpose } from './artifact.js';
import { confirmStudy } from './study.js';
import { inspectionText } from './text.js';

type SourceDependencies = Pick<Dependencies, 'tasks' | 'settings'>;

/** One earlier output whose use is permitted now. */
export interface Source {
  /** The text for internal work. Citations count its lines. */
  reference: Reference;
  artifact: Artifact;
  /** The last output of the same task that can replace this one. Possibly the same. */
  latest: Output;
  /** The text comes from an inspection, or was only reached through one. */
  internal: boolean;
  /** The beginning of an internal text that other readers may see. */
  handoff?: string;
}

export interface Sources {
  /** The selected outputs in their order, followed by everything they derive from. */
  entries: Source[];
  /** Whether any entry is internal. Then a new result is internal as well. */
  internal: boolean;
  /** The rules of the nearest inspections, for `requireInspections`. */
  rules: string[];
  /** One of these inspections has no result to rely on. */
  uninspected: boolean;
}

/**
 * Reads the outputs that a new task selects, with everything they derive from.
 * Rejects with `reference` if one does not exist in the project, with `sharing`
 * if its use or that of an origin is stopped or out of the current scope, and
 * with `snapshot` if an original is missing or altered.
 */
export async function resolveReferences(
  deps: SourceDependencies,
  project: string,
  refs: readonly string[],
  signal?: AbortSignal,
): Promise<Sources> {
  if (new Set(refs).size !== refs.length) {
    throw new ApplicationError('invalid', '同じ成果の版が複数回指定されています');
  }
  const current = await currentSettings(deps, project, signal);
  return collect(deps, project, current, { refs, missing: 'reference', purpose: 'use' }, signal);
}

/**
 * Confirms that a stored task may still use everything it derives from. Call it
 * right before an execution, an acceptance or a publication, because a person
 * can stop a source at any time. It rejects like `resolveReferences`, but a
 * missing output is a `snapshot`. It reads the settings once. To use the same
 * ones for the whole step, pass a `settings` that returns them. Only the stop of a
 * person does not matter for a `look`, whose result must lead to nothing new.
 */
export async function checkSources(
  deps: SourceDependencies,
  task: Task,
  signal?: AbortSignal,
  purpose: Purpose = 'use',
): Promise<Sources> {
  const { project: name, context, backend, from = [] } = task.input;
  const current = await currentSettings(deps, name, signal);
  // The settings only narrow these names for a project that they describe themselves.
  const project = settingsProject(current.config, name);
  if (!permits(project?.contexts, context) || !permits(project?.backends, backend)) {
    throw new ApplicationError('sharing');
  }
  await confirmStudy(deps, task, signal, purpose);
  // The workspace of the task can be wider than the sources that it cites.
  await confirmScope(deps, current, task, purpose);
  return collect(deps, name, current, { refs: from, missing: 'snapshot', purpose }, signal);
}

/** Rejects with `sharing` unless the project may still read what the task was based on. */
export async function confirmTransfer(
  deps: SourceDependencies,
  task: Task,
  signal?: AbortSignal,
  purpose: Purpose = 'use',
): Promise<void> {
  await confirmScope(deps, await currentSettings(deps, task.input.project, signal), task, purpose);
}

/**
 * Confirms that a change can be verified with the inspections that it is meant
 * to answer. Check the current project and the fixed one.
 */
export function requireInspections(
  { rules, uninspected }: Pick<Sources, 'rules' | 'uninspected'>,
  project: Omit<Project, 'pages'>,
): void {
  if (!uninspected && checkInput(() => coversInspections(project, rules))) return;
  throw new ApplicationError(
    'scope',
    '点検の基準を照合できません。対象と検査を元の設定に戻すか、登録済みの検査で点検し直してください',
  );
}

/** The texts for one worker. Only a text for other readers leaves out the internal ones. */
export function visibleReferences(
  { entries }: Pick<Sources, 'entries'>,
  mode: InstructionMode | undefined,
): Reference[] {
  return entries.map(({ reference, internal, handoff }) => {
    if (!internal || !forOthers(mode)) return reference;
    if (handoff !== undefined) return { ...reference, text: handoff };
    return { ...reference, withheld: true, text: 'この参照先の本文は点検に由来するため非表示です。' };
  });
}

/** The answers for the same worker. An earlier correction can itself name an internal finding. */
export function visibleAnswers(
  { answers, private_through: through = 0 }: Task,
  { internal }: Pick<Sources, 'internal'>,
  mode: InstructionMode | undefined,
): Record<string, Answer> | undefined {
  if (!internal || !forOthers(mode) || through === 0) return answers;
  const later = Object.entries(answers ?? {}).filter(([, { revision = 0 }]) => revision > through);
  return Object.fromEntries(later);
}

function forOthers(mode: InstructionMode | undefined): boolean {
  return mode === 'ask' || mode === 'page';
}

/** The settings in force, if they still know the project in either form. */
async function currentSettings(
  { settings }: SourceDependencies,
  name: string,
  signal: AbortSignal | undefined,
): Promise<Settings> {
  const current = await callPort(() => settings(signal), signal);
  const { config } = current;
  const known = settingsProject(config, name) !== undefined || registeredUrl(config, name) !== undefined;
  if (!known) throw new ApplicationError('sharing');
  return current;
}

/**
 * Another repository behind the same name, or a narrower scope, permits no use
 * of earlier results. A registered project shares them between its targets, as
 * long as the operator permits the one that each result was based on.
 */
async function confirmScope(
  { tasks }: OutputDependencies,
  current: Settings,
  task: Task,
  purpose: Purpose = 'use',
  ref?: string,
): Promise<void> {
  if (purpose === 'use' && stoppedProposal(task, ref)) throw new ApplicationError('sharing');
  // Old answers keep the permissions under which their contents were read.
  // A continuation using that work also needs the original sources to remain readable.
  const origins = task.development?.origins ?? [];
  const index = ref === undefined ? -1 : origins.findIndex((item) => item.refs.includes(ref));
  // A later answer used the earlier proposals, never the other way around.
  const prior = index < 0 ? origins : origins.slice(0, index + 1);
  if (index < 0) {
    if (sourceWithdrawal(task, await tasks.pinned(task), current) !== undefined)
      throw new ApplicationError('sharing');
  }
  for (const origin of prior) {
    const historical: Task = {
      ...task,
      base: origin.base,
      definition: origin.definition,
      input: { ...task.input, target: origin.target },
      pin_digest: origin.pin_digest,
      pin_revision: origin.pin_revision,
    };
    if (sourceWithdrawal(historical, await tasks.pinned(historical), current) !== undefined)
      throw new ApplicationError('sharing');
  }
}

/** Without a list, the project accepts every registered name. */
function permits(names: readonly string[] = [], name: string): boolean {
  return names.length === 0 || names.includes(name);
}

interface Selection {
  refs: readonly string[];
  /** The code for a selected output that does not exist. */
  missing: 'reference' | 'snapshot';
  purpose: Purpose;
}

async function collect(
  deps: SourceDependencies,
  name: string,
  current: Settings,
  { refs: selected, missing, purpose }: Selection,
  signal: AbortSignal | undefined,
): Promise<Sources> {
  const found = new Map<string, Source>();
  // Grows during the loop, so that the selected outputs keep the first positions.
  const refs = new Set(selected);
  let size = 0;
  for (const ref of refs) {
    signal?.throwIfAborted();
    const ancestor = !selected.includes(ref);
    const { stored, output } = await findOutput(deps, name, ref, ancestor ? 'snapshot' : missing);
    const { task } = stored;
    if (purpose === 'use' && output.withdrawn === true) throw new ApplicationError('sharing');
    await confirmStudy(deps, task, signal, purpose);
    await confirmScope(deps, current, task, purpose, output.ref);

    const source = describe(task, output, await readArtifact(deps, task, output), ancestor);
    size += Buffer.byteLength(source.reference.text);
    if (size > maxRequest) {
      throw new ApplicationError('invalid', '参照元の原文だけで送信容量を超えます。資料を絞ってください');
    }
    found.set(ref, source);
    for (const origin of source.artifact.from ?? []) refs.add(origin);
  }
  return classify(found, selected);
}

function describe({ outputs = [] }: Task, output: Output, artifact: Artifact, ancestor: boolean): Source {
  const { ref, base, inspection, handoff, content, source_text } = artifact;
  // The archived text of an inspection repeats the request, which can name internal findings.
  const text = inspection === undefined ? source_text : (handoff ?? inspectionText(inspection, base));
  if (text === undefined) throw new ApplicationError('snapshot');
  // An approved proposal can lead to trials. They are new results, not editions of it.
  const trial = output.kind === 'trial';
  const latest = outputs.findLast((later) => (later.kind === 'trial') === trial) ?? output;
  const internal = isInternal(artifact);
  const source: Source = { reference: { ref, text, ancestor }, artifact, latest, internal };
  // Citations keep their lines only if both texts begin alike.
  if (internal && content.page !== undefined && handoff && text.startsWith(handoff)) source.handoff = handoff;
  return source;
}

/**
 * Follows every branch up to its nearest inspection. That one replaces its own
 * ancestors as the basis of a verification, but they stay internal unless
 * another branch leads to them without an inspection.
 */
function classify(found: ReadonlyMap<string, Source>, selected: readonly string[]): Sources {
  const rules: string[] = [];
  let uninspected = false;
  const open = new Set(selected);
  for (const ref of open) {
    const artifact = found.get(ref)?.artifact;
    const items = artifact?.inspection?.items;
    if (items === undefined) {
      for (const origin of artifact?.from ?? []) open.add(origin);
      continue;
    }
    rules.push(...items.map(({ rule }) => rule));
    uninspected ||= items.every(({ status }) => status === 'unknown');
  }
  const entries = [...found].map(([ref, source]) => (open.has(ref) ? source : { ...source, internal: true }));
  return { entries, internal: entries.some(({ internal }) => internal), rules, uninspected };
}
