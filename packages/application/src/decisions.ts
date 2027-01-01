import { cancelBundle } from './bundles/cancel.js';
import { validateAction } from '@sacty/domain/input';
import { actions } from '@sacty/domain/task';

import { amend } from './decisions/amendment.js';
import { accept, approve } from './decisions/approval.js';
import type { Operation, Outcome } from './decisions/operation.js';
import { cleanUp, resume, stop } from './decisions/progress.js';
import { confirmRevisable, followUp, publish } from './decisions/publication.js';
import { recheck } from './decisions/recheck.js';
import { redirect } from './decisions/redirect.js';
import { replan } from './decisions/replan.js';
import { answer, revise } from './decisions/revision.js';
import { ApplicationError, checkInput } from './errors.js';
import { confirmPermission, confirmWithoutAgents, WithdrawnError } from './permission.js';
import type { createDevelopment } from './intake/development.js';
import type { Decisions, Dependencies } from './service.js';

type DecisionDependencies = Pick<Dependencies, 'tasks' | 'settings' | 'execution' | 'github' | 'now'> &
  Partial<Pick<ReturnType<typeof createDevelopment>, 'confirmDevelopment'>>;

/**
 * Carries out what a person decides about a task. Every action is stored at
 * once or not at all. Only a publication has two steps, because the outcome on
 * GitHub can stay unknown.
 */
export function createDecisions(deps: DecisionDependencies): Decisions {
  return {
    async act(id, input, by, signal) {
      const action = checkInput(() => validateAction(input));
      const stored = await deps.tasks.get(id);
      const { task } = stored;
      if (action.revision !== task.revision) throw new ApplicationError('conflict');
      if (!actions(task).includes(action.kind)) {
        if (
          action.kind === 'approve' &&
          task.state === 'proposal' &&
          task.development?.conditions.implementation_stop
        )
          throw new ApplicationError('scope', task.development.conditions.implementation_stop);
        throw new ApplicationError('action');
      }
      if (task.bundle && action.kind === 'cancel') return cancelBundle(deps, stored, by);
      if (action.kind === 'publish' || action.kind === 'reconcile') {
        if (task.state !== 'published') return publish(deps, stored, by, signal);
        return (await followUp(deps, stored, by, signal)).task;
      }

      const next = structuredClone(task);
      const { kind = action.kind, detail, objects } = await perform(deps, { task, next, action }, signal);
      signal?.throwIfAborted();
      const { note } = action;
      const event = { kind, detail: note === undefined ? detail : `${detail.replace(/。$/, '')}。${note}` };
      return (await deps.tasks.save(stored, next, { event, by, objects })).task;
    },
  };
}

/** Changes only the copy. If it rejects, nothing has been stored. */
async function perform(
  deps: DecisionDependencies,
  operation: Operation,
  signal: AbortSignal | undefined,
): Promise<Outcome> {
  switch (operation.action.kind) {
    // Stopping needs no permission. It must also work while the settings are out of reach.
    case 'pause':
    case 'cancel':
      return stop(operation);
    case 'cleanup':
      return cleanUp(operation);
    default:
      return proceed(deps, operation, signal);
  }
}

/** Everything that leads to another step requires that the current settings still permit the task. */
async function proceed(
  current: DecisionDependencies,
  operation: Operation,
  signal: AbortSignal | undefined,
): Promise<Outcome> {
  const { task, action } = operation;
  const pinned = await current.tasks.pinned(task);
  // Only the approval of a verified version does not lead to an agent.
  const confirm = action.kind === 'accept' ? confirmWithoutAgents : confirmPermission;
  const settings = await confirm(current, task, pinned, signal).catch((cause: unknown) => {
    if (
      task.development &&
      task.stage === 'respond' &&
      (action.kind === 'approve' || action.kind === 'revise') &&
      cause instanceof WithdrawnError &&
      cause.problem.code === 'forbidden'
    )
      throw new ApplicationError(
        'scope',
        '現在の運用設定では以前の作業条件を使えません。概要で「作業条件を再確認」を選び、環境や AI の送信先の変更を確認してください。',
      );
    throw cause;
  });
  // The whole action uses the settings that were confirmed here.
  const deps = { ...current, settings: async () => settings };
  switch (action.kind) {
    case 'resume':
    case 'retry':
      return resume(operation);
    case 'answer':
      return answer(operation);
    case 'revise':
      // People may have changed, closed or merged the pull request since the last look at it.
      if (task.state === 'published') await confirmRevisable(deps, task, signal);
      return revise(operation);
    case 'amend':
      return amend(operation);
    case 'approve':
      if (task.development) {
        if (!current.confirmDevelopment) throw new ApplicationError('settings');
        await current.confirmDevelopment(task, settings, signal);
      }
      return approve(deps, operation, pinned, signal);
    case 'accept':
      return accept(deps, operation, pinned, settings, signal);
    case 'replan':
      return replan(deps, operation);
    case 'recheck':
      return recheck(deps, operation, pinned, settings);
    case 'redirect':
      return redirect(operation, pinned);
    default:
      throw new ApplicationError('action');
  }
}
