import type { Staffing, StageOptions } from '@sacty/contracts/staffing';
import type { Task } from '@sacty/contracts/task';
import { fixedAssignment, permittedProviders } from '@sacty/domain/project';
import { isReassignment, mayReassign, stageOptions } from '@sacty/domain/staffing';
import { cliNames } from '@sacty/domain/switching';
import { confirmLinked } from '../bundles/fence.js';
import { ApplicationError, isApplicationError } from '../errors.js';
import { confirmPermission } from '../permission.js';
import type { Dependencies } from '../service.js';

type Deps = Pick<Dependencies, 'tasks' | 'settings'>;

export async function choices(
  deps: Deps,
  task: Task,
  signal?: AbortSignal,
): Promise<StageOptions[] | undefined> {
  if (!mayReassign(task)) return;
  try {
    const pinned = await deps.tasks.pinned(task);
    const settings = await confirmPermission(deps, task, pinned, signal);
    const list = stageOptions(task, pinned, settings.config);
    return list.length ? list : undefined;
  } catch (error) {
    signal?.throwIfAborted();
    if (!isApplicationError(error)) throw error;
    // An unavailable setting must not make a saved task unreadable.
    return;
  }
}

export function staffing(deps: Deps): Staffing {
  return {
    async reassign(id, move, by, signal) {
      if (!isReassignment(move)) throw new ApplicationError('invalid');
      const stored = await deps.tasks.get(id);
      const { task } = stored;
      const { revision, stage, provider, when } = move;
      if (revision !== task.revision) throw new ApplicationError('conflict');
      if (!mayReassign(task)) throw new ApplicationError('action');
      const pinned = await deps.tasks.pinned(task);
      const settings = await confirmPermission(deps, task, pinned, signal);
      await confirmLinked({ ...deps, settings: async () => settings }, task, signal);
      const entry = stageOptions(task, pinned, settings.config).find((e) => e.stage === stage);
      if (!entry) throw new ApplicationError('scope', 'この工程で選べる別の担当がありません');
      const restarting = when === 'restart';
      if (restarting && (!entry.restart || provider === 'auto' || entry.current === provider))
        throw new ApplicationError('action');
      if (provider !== 'auto' && !entry.choices.some((c) => c.provider === provider))
        throw new ApplicationError('scope');
      if (!restarting && (entry.preferred ?? 'auto') === provider) throw new ApplicationError('action');
      const next = structuredClone(task);
      next.preferences ??= {};
      if (provider === 'auto') {
        delete next.preferences[stage];
        if (!Object.keys(next.preferences).length) delete next.preferences;
      } else next.preferences[stage] = { provider, revision: revision + 1 };

      // Do not use pause/resume. A reassignment must not renew retries or close a PR review.
      if (restarting) {
        if (!next.active) throw new ApplicationError('action');
        for (const attempt of [next.active, ...(next.peers ?? [])]) {
          attempt.replaced = true;
          delete attempt.faults;
          delete attempt.not_before;
        }
        if (next.workspace) next.workspace.retire = true;
        next.state = 'stopping';
        next.after = 'queued';
      }
      const old =
        (restarting ? entry.current : entry.preferred) ??
        entry.current ??
        permittedProviders(task, pinned, settings.config)[0];
      const name = (provider?: 'auto' | 'codex' | 'claude') => {
        if (!provider || provider === 'auto') return '自動選択';
        const model = fixedAssignment(pinned, stage, provider)?.agent.model;
        return cliNames[provider] + (model ? ' (' + model + ')' : '');
      };
      const start = restarting
        ? '処理中の ' + entry.restart + ' 件を停止してこの工程をやり直します'
        : '次回この工程を始めるときから適用します';
      const event = {
        kind: 'reassigned',
        detail: stage + ' の担当を変更しました。' + name(old) + ' → ' + name(provider) + '。' + start,
      };
      signal?.throwIfAborted();
      return (await deps.tasks.save(stored, next, { by, event })).task;
    },
  };
}
