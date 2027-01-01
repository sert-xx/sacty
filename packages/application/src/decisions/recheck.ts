import { digest } from '@sacty/contracts/digest';
import type { Pinned, Task } from '@sacty/contracts/task';
import { changeChecks, currentGrant, extendChecks, runningSettings } from '@sacty/domain/project';
import { lacksCheck, verified } from '@sacty/domain/task';
import { observationSeal } from '@sacty/domain/verification';

import { nothingAdded } from '../added-checks.js';
import { ApplicationError, checkInput } from '../errors.js';
import { replacePin } from '../evidence.js';
import type { Settings } from '../ports.js';
import type { Dependencies } from '../service.js';
import { clearChecks } from '../transitions.js';
import { currentVersion } from '../versions.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

/**
 * Verifies the same version again with the checks that the operator has added.
 * Commands only ever come from the settings, never from a task or an action.
 */
export async function recheck(
  { tasks }: Pick<Dependencies, 'tasks'>,
  { task, next }: Operation,
  pinned: Pinned,
  settings: Settings,
): Promise<Outcome> {
  const busy = task.active !== undefined || (task.peers ?? []).length > 0;
  if (busy || !lacksCheck(task) || !verified(task)) throw new ApplicationError('action');
  const grant = currentGrant(task, pinned, settings);
  if (grant === undefined) throw new ApplicationError('scope');
  // The general rule cannot tell that an addition exists, but for another repository.
  if (task.definition !== undefined && grant.project.checks.length <= pinned.project.checks.length) {
    throw new ApplicationError('invalid', nothingAdded(task));
  }
  const project = checkInput(() => extendChecks(pinned.project, grant.project, pinned.environment));
  // Its paths select the conditional checks.
  await currentVersion({ tasks }, task);

  const extended: Pinned = { ...pinned, project };
  const pin = replacePin(next, extended);
  clearChecks(next);
  clear(next, 'repair', 'observer_retries');
  const added = project.checks.length - pinned.project.checks.length;
  const total = changeChecks(task, extended).checks.length;
  let detail = `設定から検証を${added}件追加。同じ差分で全${total}件を再実行します。`;
  if (await reusesReports(tasks, task, extended)) {
    detail += '入力が同じコード観測を再利用し、検証と総合判断を更新します。';
  } else {
    clear(next, 'reports', 'observation_seal');
  }
  enqueue(next, 'verify');
  return { detail, objects: [pin] };
}

/** Only the commands may differ. A source can be stopped later, so its reports are made again. */
async function reusesReports(tasks: Dependencies['tasks'], task: Task, extended: Pinned): Promise<boolean> {
  const { observation_seal: seal, decisions = [], input } = task;
  const last = decisions.at(-1);
  if (seal === undefined || last === undefined || (input.from ?? []).length > 0) return false;
  // The observers were sealed with the image that they ran in.
  if (seal !== observationSeal(task, runningSettings(task, extended))) return false;
  await tasks.confirm(task, `decision/${last.id}`, digest(last));
  return true;
}
