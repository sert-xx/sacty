import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Feedback, FeedbackMode, Task } from '@sacty/contracts/task';
import { validateFeedback } from '@sacty/domain/input';

import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { original } from '../history.js';
import { recordedTrial } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { watchObject } from '../watches.js';

const labels: Readonly<Record<FeedbackMode, string>> = {
  reject: '不採用・引き継ぎ停止',
  watch: '再発の追跡',
  withdraw: '参考利用の停止',
  clear: '追記の解除',
};

/**
 * Adds the assessment of a person to a record. The record and its verdict stay
 * as they are. Only `watch` shares something with other tasks, so nothing but a
 * watch depends on the current settings.
 */
export async function addFeedback(
  deps: Pick<Dependencies, 'tasks' | 'store' | 'settings'>,
  id: string,
  feedback: Feedback,
  signal?: AbortSignal,
): Promise<Task> {
  const request = checkInput(() => validateFeedback(feedback));
  const { ref, mode } = request;
  const stored = await deps.tasks.get(id);
  const { task } = stored;
  if (task.revision !== request.revision) throw new ApplicationError('conflict');
  const entry = await original(deps, task, ref, signal);
  if (entry.actions?.includes(mode) !== true) throw new ApplicationError('action');

  const next = structuredClone(task);
  const note: Feedback = { ...request, revision: task.revision + 1 };
  next.feedback = [...(next.feedback ?? []), note];
  const objects: StoredObject[] = [evidence(`feedback/${note.revision}`, note)];
  if (mode === 'watch') {
    const watch = await watchObject(deps, task, entry, signal);
    if (watch !== undefined) objects.push(watch);
  } else {
    const trial = await recordedTrial(deps, task, entry, signal);
    if (trial === undefined && entry.kind === 'decision') {
      throw new ApplicationError('action', 'この判断に対応する保存済みの試作がありません');
    }
    if (mode === 'clear') release(next, ref);
    else if (trial !== undefined) hold(next, trial.ref, ref);
  }

  signal?.throwIfAborted();
  const event = { kind: 'feedback', detail: `${ref}\u3000${labels[mode]}` };
  return (await deps.tasks.save(stored, next, { event, objects })).task;
}

function hold({ outputs = [] }: Task, trial: string, ref: string): void {
  for (const output of outputs) {
    if (output.ref !== trial) continue;
    output.withdrawn = true;
    output.holds = [...(output.holds ?? []), ref];
  }
}

/**
 * Removes one objection. The use stays stopped, because a person has to resume
 * it. A later trial of the same version can have taken over the objection.
 */
function release({ outputs = [] }: Task, ref: string): void {
  for (const output of outputs) {
    const left = output.holds?.filter((held) => held !== ref) ?? [];
    if (left.length > 0) output.holds = left;
    else delete output.holds;
  }
}
