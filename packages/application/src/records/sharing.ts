import type { Creator, SharingMode, Task } from '@sacty/contracts/task';
import { sameTrials } from '@sacty/domain/task';

import { holdRepair } from '../decisions/progress.js';
import { ApplicationError } from '../errors.js';
import { confirmTransfer, findOutput } from '../outputs.js';
import type { Dependencies } from '../service.js';

/**
 * Stops or resumes the use of a result by later tasks. For a trial, this always
 * concerns every trial of the same change. The result itself stays readable. A
 * stop needs no settings, so that it is possible at any time. It also holds an
 * automatic repair of the result, which only a person lets go on.
 */
export async function changeSharing(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  ref: string,
  revision: number,
  mode: SharingMode,
  by: Creator,
  signal?: AbortSignal,
): Promise<Task> {
  if (mode !== 'stop' && mode !== 'resume') throw new ApplicationError('invalid');
  const { stored, output } = await findOutput(deps, '', ref);
  const { task } = stored;
  if (task.revision !== revision) throw new ApplicationError('conflict');
  const publishing = task.page_pending !== undefined || task.state === 'publishing';
  const stopped = output.withdrawn === true;
  if (publishing || stopped === (mode === 'stop')) throw new ApplicationError('action');
  if (mode === 'resume') {
    if ((output.holds ?? []).length > 0) {
      throw new ApplicationError(
        'action',
        'この版に不採用または参考利用の停止があります。原文の記録で解除してから再開してください',
      );
    }
    // A personal stop must not block its own removal. Operator permissions still apply.
    // Every subsequent use independently checks all earlier stops.
    await confirmTransfer(deps, task, signal, 'look');
  }

  const next = structuredClone(task);
  const results = sameTrials(next, output);
  for (const result of results) {
    if (mode === 'stop') result.withdrawn = true;
    // A withdrawn log can still stop the one trial that ended with it.
    else if ((result.holds ?? []).length === 0) delete result.withdrawn;
  }
  signal?.throwIfAborted();
  let detail = `成果 ${ref} の引き継ぎを${mode === 'stop' ? '停止' : '再開'}しました`;
  if (mode === 'stop') detail += holdRepair(task, next, results);
  return (await deps.tasks.save(stored, next, { event: { kind: 'sharing', detail }, by })).task;
}
