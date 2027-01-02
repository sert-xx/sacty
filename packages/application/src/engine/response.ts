import { checkCommands } from '@sacty/domain/services';
import { interpretation } from '../operations/interpretation.js';
import { acceptReviewAnalysis } from '../reviews/round.js';
import type { Material } from '@sacty/contracts/config';
import type { Instructions, Result } from '@sacty/contracts/job';
import type { Deliverable } from '@sacty/contracts/policy';
import { hasWithheld, locate } from '@sacty/domain/job';
import { consultable, readProhibitions } from '@sacty/domain/job/prohibitions';
import { fixedAssignment } from '@sacty/domain/project';
import { orchestrated } from '@sacty/domain/task';

import { readBase, readManifest } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { addResponse, bindEvidence, citedReferences } from '../outputs.js';
import { readPack } from '../pack.js';
import type { Dependencies } from '../service.js';
import { beginInspection, finish, type Transition } from '../transitions.js';
import { consultationInput } from './consultation.js';
import { activeAttempt, type Turn } from './turn.js';

type ResponseDependencies = Pick<Dependencies, 'tasks' | 'settings'> & {
  store: Pick<Dependencies['store'], 'object'>;
};

/**
 * Adopts the answer of a consultation. It never changes a file. A proposal
 * still needs the approval of a person, and an inspection only runs what the
 * operator has registered.
 */
export async function acceptResponse(
  deps: ResponseDependencies,
  turn: Turn,
  { response, analysis }: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { task, pinned } = turn;
  if (task.external_review) return acceptReviewAnalysis(deps.tasks, task, analysis);
  const { spec } = activeAttempt(task);
  const { candidate, notes_only: notes = false } = task;
  const consulting = orchestrated(task) && candidate === undefined;
  if (!consulting || notes !== (pinned.project.source === 'notes' || !!task.audit_of)) {
    throw new ApplicationError('invalid', '相談の成果を確認できません');
  }
  // A person can have stopped a source since the request was sent.
  const { input, sources } = await consultationInput(deps, turn, signal);
  const content = await confirmCitations(deps, turn, input, response);

  const next = structuredClone(task);
  next.route_reason = content.reason;
  next.retries = 0;
  delete next.guidance;

  if (
    task.audit_of &&
    (content.proposal || content.inspect || content.use_inspection || content.page || content.epic)
  ) {
    throw new ApplicationError('invalid');
  }
  if (task.operation) return interpretation(next, content);

  const { use_inspection: requested, proposal, evidence: citations, reason } = content;
  const unseen = input.mode === 'ask' && hasWithheld(input) && proposal !== undefined;
  if (requested !== undefined || unseen) {
    // A proposal has to know the findings that were withheld from this answer.
    next.internal_mode = requested ?? 'plan';
    const detail = `内部向けの ${next.internal_mode} に限って点検の範囲と結果を渡します`;
    return finish(next, 'queued', { kind: 'inspection_context', detail });
  }
  if (content.inspect === true) return beginInspection(next, pinned);

  const { actions, ...output } = content;
  const artifact = addResponse(next, output, input, sources.internal);
  if (next.service_work && !next.service_work.closed) {
    next.service_work.closed = true;
    if (actions?.length) {
      checkInput(() => checkCommands(actions, input.services, next.input.request));
      next.service_work.effects = actions.map((command) => ({ command, status: 'ready' }));
      if (next.workspace) next.workspace.retire = true;
      return finish(
        next,
        'queued',
        { kind: 'service_planned', detail: 'サービスごとの更新内容を保存しました' },
        [artifact],
      );
    }
  }
  if (proposal === undefined) {
    return finish(next, 'delivered', { kind: 'delivered', detail: reason }, [artifact]);
  }
  next.brief = proposal;
  const cited = citedReferences(citations, input.references);
  next.proposal_evidence = bindEvidence(citations, proposal.criteria, cited);
  const record = evidence(`proposal/${spec.id}`, proposal);
  return finish(next, 'proposal', { kind: 'proposal', detail: reason }, [record, artifact]);
}

/**
 * The quotes have to be in the same texts that the worker received. The files of
 * the skills are those that were fixed at intake, whatever their source says now.
 * Rejects with `snapshot` if they are missing or altered, because no other answer
 * could correct that.
 *
 * A file that the rules forbid to this CLI counts as unknown, exactly as in the
 * runtime. This only judges the quotes. It cannot tell what else the worker knew.
 */
async function confirmCitations(
  deps: ResponseDependencies,
  { task, pinned }: Turn,
  input: Instructions,
  response: Deliverable | undefined,
): Promise<Deliverable> {
  const role = fixedAssignment(pinned, 'respond', activeAttempt(task).agent?.provider);
  // Nobody can have been asked without it.
  if (role === undefined) throw new ApplicationError('snapshot');
  const context: Partial<Material> = pinned.context.respond ?? {};
  const prohibitions = readProhibitions({ agent: role.agent, context });

  const remote = task.remote_source === true;
  const base = remote ? undefined : await readBase(deps, task);
  const fetched = remote ? await readManifest(deps, task) : undefined;
  const fixed = context.pack === undefined ? undefined : await readPack(deps, task, context.pack);

  const files = base && consultable(prohibitions, base, 'project');
  const manifest = fetched && {
    ...fetched,
    entries: consultable(prohibitions, fetched.entries, 'project'),
  };
  const pack = fixed && consultable(prohibitions, fixed, 'pack');
  return checkInput(() => locate(input, response, files, manifest, context.knowledge, false, pack));
}
