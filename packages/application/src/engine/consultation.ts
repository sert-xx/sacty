import { currentServices } from '../operations/links.js';
import { confirmLinked } from '../bundles/fence.js';
import { reviewInput, reviewPatch } from '@sacty/domain/reviews/assessment';
import { reviewPacket } from '../reviews/round.js';
import type { Instructions } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { supportsEnvironment } from '@sacty/domain/job';
import { orchestrated } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { checkSources, type Sources, visibleAnswers, visibleReferences } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { checkEnvironment, statement } from './input.js';
import { instruction } from '../operations/interpretation.js';
import type { Turn } from './turn.js';

/**
 * What the worker of a consultation receives. Sending the request and accepting
 * its answer must both use this, because the quotes count the lines of these
 * texts. It confirms again that every source may still be used.
 */
export async function consultationInput(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  { task, pinned, settings }: Turn,
  signal?: AbortSignal,
): Promise<{ input: Instructions; sources: Sources }> {
  const mode = consultationMode(task);
  await confirmLinked(deps, task, signal);
  const sources = await checkSources(deps, task, signal);
  const input: Instructions = {
    ...statement(task),
    mode,
    notes_only: task.notes_only,
    target_pending:
      (task.notes_only &&
        (mode === 'ask' || mode === 'plan') &&
        Object.keys(pinned.definition?.definition.targets ?? {}).length > 0) ||
      undefined,
    previous_proposal: mode === 'plan' && (task.development || task.service_work) ? task.brief : undefined,
    criteria: task.input.criteria ?? [],
    // An approved proposal is implemented and checked there without another plan.
    environment: supportsEnvironment('respond', mode) ? checkEnvironment(task, pinned) : undefined,
    // Neither text may tell other readers what an inspection has found.
    answers: visibleAnswers(task, sources, mode),
    references: visibleReferences(sources, mode),
    source_paths: task.source_paths,
    can_split: orchestrated(task),
  };
  if (task.service_work) {
    input.services = currentServices(settings.config, task, mode);
    const { attempt, calls } = task.service_work;
    if (attempt && attempt !== task.active?.spec.id && calls) {
      input.previous_service_calls = calls.filter((c) => c.method !== 'GET');
    }
  }
  if (task.audit_of) {
    // The controller checks the original scope. A notes-only worker has no paths at all.
    delete input.allowed_paths;
    delete input.can_split;
    delete input.environment;
    delete input.target_pending;
  }
  if (task.operation) {
    input.request = instruction(task);
    delete input.can_split;
  }
  if (task.external_review) {
    const packet = await reviewPacket(deps.tasks, task);
    input.inspect_pull = reviewInput(task.external_review, packet);
    input.patch = reviewPatch(packet.files);
    delete input.target_pending;
    delete input.can_split;
  }
  return { input, sources };
}

/** A mode that leads straight to a change has no consultation. */
function consultationMode({ internal_mode, preference, input }: Task): Instructions['mode'] {
  const mode = internal_mode ?? preference ?? input.mode;
  if (mode === 'quick' || mode === 'auto' || mode === 'prepare') throw new ApplicationError('snapshot');
  return mode;
}
