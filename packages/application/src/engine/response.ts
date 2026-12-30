import type { Instructions, Result } from '@sacty/contracts/job';
import type { Deliverable } from '@sacty/contracts/policy';
import { hasWithheld, locate } from '@sacty/domain/job';
import { orchestrated } from '@sacty/domain/task';

import { readBase, readManifest } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { addResponse, bindEvidence, citedReferences } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { beginInspection, finish, type Transition } from '../transitions.js';
import { consultationInput } from './consultation.js';
import { activeAttempt, type Turn } from './turn.js';

/**
 * Adopts the answer of a consultation. It never changes a file. A proposal
 * still needs the approval of a person, and an inspection only runs what the
 * operator has registered.
 */
export async function acceptResponse(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  turn: Turn,
  { response }: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task, pinned } = turn;
  const { spec } = activeAttempt(task);
  const { candidate, notes_only: notes = false } = task;
  const consulting = orchestrated(task) && candidate === undefined;
  if (!consulting || notes !== (pinned.project.source === 'notes')) {
    throw new ApplicationError('invalid', '相談の成果を確認できません');
  }
  // A person can have stopped a source since the request was sent.
  const { input, sources } = await consultationInput(deps, turn, signal);
  const content = await confirmCitations(deps, turn, input, response);

  const next = structuredClone(task);
  next.route_reason = content.reason;
  next.retries = 0;
  delete next.guidance;

  const { use_inspection: requested, proposal, evidence: citations, reason } = content;
  const unseen = input.mode === 'ask' && hasWithheld(input) && proposal !== undefined;
  if (requested !== undefined || unseen) {
    // A proposal has to know the findings that were withheld from this answer.
    next.internal_mode = requested ?? 'plan';
    const detail = `内部向けの ${next.internal_mode} に限って点検の範囲と結果を渡します`;
    return finish(next, 'queued', { kind: 'inspection_context', detail });
  }
  if (content.inspect === true) return beginInspection(next, pinned);

  const artifact = addResponse(next, content, input, sources.internal);
  if (proposal === undefined) {
    return finish(next, 'delivered', { kind: 'delivered', detail: reason }, [artifact]);
  }
  next.brief = proposal;
  const cited = citedReferences(citations, input.references);
  next.proposal_evidence = bindEvidence(citations, proposal.criteria, cited);
  const record = evidence(`proposal/${spec.id}`, proposal);
  return finish(next, 'proposal', { kind: 'proposal', detail: reason }, [record, artifact]);
}

/** The quotes have to be in the same texts that the worker received. */
async function confirmCitations(
  deps: Pick<Dependencies, 'tasks'>,
  { task, pinned }: Turn,
  input: Instructions,
  response: Deliverable | undefined,
): Promise<Deliverable> {
  const remote = task.remote_source === true;
  const files = remote ? undefined : await readBase(deps, task);
  const manifest = remote ? await readManifest(deps, task) : undefined;
  const { knowledge } = pinned.context.respond ?? {};
  return checkInput(() => locate(input, response, files, manifest, knowledge, false));
}
