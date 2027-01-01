import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Creator, Feedback, FeedbackMode, Output, Task } from '@sacty/contracts/task';
import { validateFeedback } from '@sacty/domain/input';
import { latest, sameTrials } from '@sacty/domain/task';

import { holdRepair } from '../decisions/progress.js';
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
  by: Creator,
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
  let detail = `${ref}\u3000${labels[mode]}`;
  if (mode === 'watch') {
    const watch = await watchObject(deps, task, entry, signal);
    if (watch !== undefined) objects.push(watch);
  } else {
    const trial = await recordedTrial(deps, task, entry, signal);
    if (trial === undefined && entry.kind === 'decision') {
      throw new ApplicationError('action', 'この判断に対応する保存済みの試作がありません');
    }
    if (mode === 'clear') {
      release(next, ref);
    } else if (trial !== undefined) {
      // A rejection is about the change. A withdrawn log only concerns its own run.
      const held = sameTrials(next, trial).filter((other) => mode === 'reject' || other.ref === trial.ref);
      hold(held, ref);
      const current = held.at(-1) === latest(next);
      if (mode === 'reject' && current && endApproval(next)) detail += '。この版の承認を取り消しました';
      detail += holdRepair(task, next, held);
    }
  }

  signal?.throwIfAborted();
  return (await deps.tasks.save(stored, next, { event: { kind: 'feedback', detail }, by, objects })).task;
}

/**
 * Whoever lifts the rejection later need not know who had approved the version
 * before it. So nothing but a new approval permits its publication again.
 */
function endApproval(next: Task): boolean {
  if (next.state !== 'approved') return false;
  next.state = 'ready';
  // A refused publication belonged to that approval.
  delete next.problem;
  return true;
}

function hold(trials: readonly Output[], ref: string): void {
  for (const trial of trials) {
    trial.withdrawn = true;
    trial.holds = [...(trial.holds ?? []), ref];
  }
}

/**
 * Removes one objection from every trial that it has reached. Their use stays
 * stopped, because a person has to resume it.
 */
function release({ outputs = [] }: Task, ref: string): void {
  for (const output of outputs) {
    const left = output.holds?.filter((held) => held !== ref) ?? [];
    if (left.length > 0) output.holds = left;
    else delete output.holds;
  }
}
