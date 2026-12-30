import type { Problem } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';
import { allowed } from '@sacty/domain/project';

import { ApplicationError, callPort } from './errors.js';
import type { Settings } from './ports.js';
import type { Dependencies } from './service.js';

/** Why a task stops if its permission was withdrawn after intake. */
export const revoked: Readonly<Problem> = {
  code: 'revoked',
  message: 'プロジェクト、担当または実行先の許可が変更されました。現在の設定を確認してください',
};

/**
 * Call it right before a step that relies on the settings fixed at intake: an
 * execution, an approval, a share or a publication. It reads the settings in
 * force and returns them only if they still permit all of the fixed ones. Use
 * the returned settings for that step, never those of an earlier call.
 *
 * It rejects with `scope` if a permission was withdrawn. Any other failure only
 * means that the settings could not be read, so it must not revoke the task.
 */
export async function confirmPermission(
  { settings }: Pick<Dependencies, 'settings'>,
  task: Task,
  pinned: Pinned,
  signal?: AbortSignal,
): Promise<Settings> {
  const current = await callPort(() => settings(signal), signal);
  if (!allowed(task, pinned, current)) throw new ApplicationError('scope', revoked.message);
  return current;
}
