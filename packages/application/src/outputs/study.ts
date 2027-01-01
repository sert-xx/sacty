import { digest } from '@sacty/contracts/digest';
import type { Output, Recollection, Study, Task } from '@sacty/contracts/task';
import { short } from '@sacty/domain/policy';
import { shorten, withdrawn } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { original } from '../history.js';
import { ifIntact } from '../versions.js';
import {
  findOutput,
  isInternal,
  readArtifact,
  recordedTrial,
  type OutputDependencies,
  type Purpose,
} from './artifact.js';

/** What a new task needs to derive a lesson from one record. */
export interface StudySource {
  /** The reference of the trial that shows the outcome. */
  trial: string;
  /** One line of the record, exactly as it was written. */
  quote: string;
}

/**
 * Finds the trial that belongs to a failed check or a decision. Undefined if
 * no lesson can be derived from this record, or if a person has stopped its
 * use. Confirm the scope of the task with `confirmTransfer` as well.
 */
export async function findStudy(
  deps: OutputDependencies,
  task: Task,
  entry: Recollection,
  signal?: AbortSignal,
  purpose: Purpose = 'use',
): Promise<StudySource | undefined> {
  const quote = quotation(entry);
  // Source code is often indented with tabs.
  if (!short(quote.replaceAll('\t', ' '), 320)) return undefined;
  if (purpose === 'use' && withdrawn(task, entry.ref)) return undefined;
  const trial = (await recordedTrial(deps, task, entry, signal)) ?? laterTrial(task, entry);
  // A stopped trial is never skipped in favor of a later one.
  if (trial === undefined || (purpose === 'use' && trial.withdrawn === true)) return undefined;
  if (isInternal(await readArtifact(deps, task, trial))) return undefined;
  return { trial: trial.ref, quote };
}

/** Binds a new task to the record as it reads now. Later assessments do not change it. */
export function createStudy(entry: Recollection): Study {
  const { ref, kind, title, text, candidate_id, digest: version, criteria, exit, command, truncated } = entry;
  const fingerprint = digest({
    ref,
    kind,
    title,
    text,
    candidate_id,
    digest: version,
    criteria,
    exit,
    command,
    truncated,
  });
  return { ref, fingerprint };
}

/**
 * Confirms the record behind a lesson, because its withdrawal leaves no trace
 * in the trial. Rejects with `sharing` if a person has stopped its use, and
 * with `snapshot` if it is no longer the one that the task was given.
 */
export async function confirmStudy(
  deps: OutputDependencies,
  { study, input }: Task,
  signal?: AbortSignal,
  purpose: Purpose = 'use',
): Promise<void> {
  if (study === undefined) return;
  const { project, from = [] } = input;
  if (from.length !== 1) throw new ApplicationError('snapshot');
  const [ref] = from;
  const { task } = (await findOutput(deps, project, ref, 'snapshot')).stored;
  if (purpose === 'use' && withdrawn(task, study.ref)) throw new ApplicationError('sharing');

  const entry = await ifIntact(() => original(deps, task, study.ref, signal));
  if (entry === undefined || createStudy(entry).fingerprint !== study.fingerprint) {
    throw new ApplicationError('snapshot');
  }
  const source = await findStudy(deps, task, entry, signal, purpose);
  if (source?.trial !== ref) throw new ApplicationError('sharing');
}

/** Empty for every record that does not state a result. */
function quotation({ kind, text, exit = 0 }: Recollection): string {
  if (kind === 'decision') return excerpt(text.split('\n', 1)[0], 280);
  return kind === 'check' && exit !== 0 ? excerpt(failureLine(text), 220) : '';
}

/** The mark of a cut is not part of the original. */
function excerpt(line: string, limit: number): string {
  return shorten(line, limit).replace(/…$/, '');
}

/** A useful line of a log. An unknown format gives its first line. */
function failureLine(output: string): string {
  const lines = output.split('\n').map((line) => line.trim());
  const telling = lines.find(
    (line) => /^(?:FAIL |--- FAIL:|AssertionError:)/.test(line) || / lint\/|: error /.test(line),
  );
  return telling ?? lines.find((line) => line !== '') ?? '';
}

/** The first outcome after an intermediate failure, even if the change differs by then. */
function laterTrial({ outputs = [] }: Task, { kind, revision = 0 }: Recollection): Output | undefined {
  if (kind !== 'check') return undefined;
  return outputs.find((output) => output.kind === 'trial' && deliveredAt(output) > revision);
}

function deliveredAt({ ref }: Output): number {
  return Number(ref.slice(ref.lastIndexOf('@') + 1));
}
