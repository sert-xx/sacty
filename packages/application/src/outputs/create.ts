import { digest, sha256 } from '@sacty/contracts/digest';
import type { Instructions, Reference } from '@sacty/contracts/job';
import type { Citation, Deliverable } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Artifact, Basis, InspectionReport, Output, Pinned, Task, Trial } from '@sacty/contracts/task';
import { orderedAnswers } from '@sacty/domain/job';
import { headline } from '@sacty/domain/policy';
import { lookup } from '@sacty/domain/policy/shape';
import { criteria, halted, orchestrated, shorten } from '@sacty/domain/task';

import { withoutDirections } from '../decisions/answers.js';
import { evidence } from '../evidence.js';
import { ifIntact } from '../versions.js';
import { artifactKind, findOutput, isInternal, readArtifact, type OutputDependencies } from './artifact.js';
import { archiveText, inspectionText, pageText, trialLabel } from './text.js';

/** A task before its next save, or before its first one. */
type Draft = Pick<Task, 'id' | 'base' | 'input' | 'answers' | 'outputs' | 'route_reason'> &
  Partial<Pick<Task, 'revision'>>;

/** What distinguishes a new artifact. Everything else comes from its task. */
type Result = Pick<Artifact, 'content'> &
  Partial<Pick<Artifact, 'trial' | 'internal' | 'handoff' | 'inspection' | 'cited' | 'corrections'>>;

/**
 * Adds an answer to a task. Like the functions below, it changes only the
 * outputs. Save the returned object together with the task. `sent` is what the
 * worker received, because the citations refer to it.
 */
export function addResponse(
  next: Draft,
  content: Deliverable,
  sent: Pick<Instructions, 'references' | 'answers'>,
  internal: boolean,
): StoredObject {
  const result: Result = {
    content,
    cited: citedReferences(content.evidence, sent.references),
    corrections: orderedAnswers(sent.answers),
  };
  if (internal) {
    result.internal = true;
    if (content.page !== undefined) result.handoff = pageText(content.page);
  }
  return add(next, headline(content), result);
}

/** Adds the report of an inspection, whose reason is the one stored in the task. */
export function addInspection(next: Draft, inspection: InspectionReport): StoredObject {
  return add(next, inspection.summary, {
    inspection,
    handoff: inspectionText(inspection, next.base),
    content: { ...emptyContent(), inspect: true, reason: next.route_reason ?? '' },
    corrections: orderedAnswers(next.answers),
  });
}

/**
 * Adds the verified candidate at the end of the work, as history without any
 * right to apply it. `record` is the evidence for the outcome, stored in the
 * same save. If a person has stopped this content, the new trial stays stopped.
 */
export async function addTrial(
  deps: OutputDependencies,
  next: Task,
  { project }: Pick<Pinned, 'project'>,
  { status, decision, required }: Pick<Trial, 'status' | 'decision' | 'required'>,
  record: StoredObject,
): Promise<StoredObject> {
  const { candidate, checks = [], check_notes: notes, proposal_evidence: proposed = [], input } = next;
  if (candidate === undefined || checks.length === 0) {
    throw new TypeError('検証した差分がないため、試作を記録できません');
  }
  const agreed = criteria(next);
  const trial: Trial = {
    candidate: candidate.id,
    digest: candidate.digest,
    status,
    summary:
      candidate.kept === undefined
        ? candidate.summary
        : '確認をやり直した版で、差分はその前と同じです。今回の説明は元の依頼の履歴にあります。',
    decision: shorten(decision, 480),
    criteria: agreed,
    required,
    exits: checks.map(({ exit }) => exit),
    notes,
    // A criterion that a person has replaced was not part of this attempt.
    basis: proposed.filter(({ condition }) => condition === undefined || agreed.includes(condition)),
    record: record.name,
    record_digest: sha256(record.data),
  };
  // Without an orchestrator, a direction only joins the answers once a later one
  // has replaced it. To the reader of a result, it would look like the current one.
  const answers = orchestrated(next) ? next.answers : withoutDirections(next.answers);
  const result: Result = { trial, content: emptyContent(), corrections: orderedAnswers(answers) };
  if ((project.inspections ?? []).length > 0 || (await derivesInternal(deps, next))) result.internal = true;

  const stopped = halted(next, candidate.digest);
  const title = `${trialLabel(status)}\u3000${input.title}`;
  return add(next, title, result, stopped && { withdrawn: true, holds: stopped.holds });
}

/** The artifacts behind the source names that the citations use. */
export function citedReferences(
  citations: readonly Citation[],
  references: readonly Reference[] = [],
): Record<string, string> {
  const used = new Set(citations.map(({ source }) => source));
  const named = references.map(({ ref }, i): [string, string] => [`@${i + 1}`, ref]);
  return Object.fromEntries(named.filter(([name]) => used.has(name)));
}

/** Binds citations to texts, because a person can edit or reorder the criteria later. */
export function bindEvidence(
  citations: readonly Citation[],
  conditions: readonly string[],
  cited: Readonly<Record<string, string>> = {},
): Basis[] {
  return citations.map((citation) => ({
    ...citation,
    ref: lookup(cited, citation.source),
    // Undefined for a citation without a criterion.
    condition: conditions[(citation.criterion ?? 0) - 1],
  }));
}

function add(
  next: Draft,
  title: string,
  result: Result,
  stop?: Pick<Output, 'withdrawn' | 'holds'>,
): StoredObject {
  const { id, base, input, revision = 0, outputs = [] } = next;
  const ref = `${id}@${revision + 1}`;
  const { title: subject, request, criteria: conditions, from } = input;
  const artifact: Artifact = { ...result, ref, base, title: subject, request, criteria: conditions, from };
  artifact.source_text = archiveText(artifact);
  const kind = artifactKind(artifact);
  next.outputs = [...outputs, { ...stop, ref, kind, digest: digest(artifact), title: shorten(title, 120) }];
  return evidence(`artifact/${ref}`, artifact);
}

function emptyContent(): Deliverable {
  return { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] };
}

/** A stop only concerns the use of an origin. One that cannot be confirmed might be internal. */
async function derivesInternal(deps: OutputDependencies, { input }: Task): Promise<boolean> {
  for (const ref of input.from ?? []) {
    const origin = await ifIntact(async () => {
      const { stored, output } = await findOutput(deps, input.project, ref, 'snapshot');
      return readArtifact(deps, stored.task, output);
    });
    if (origin === undefined || isInternal(origin)) return true;
  }
  return false;
}
