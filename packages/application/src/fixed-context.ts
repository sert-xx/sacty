import { digest } from '@sacty/contracts/digest';
import type { ContextMaterial, Pinned, Task } from '@sacty/contracts/task';

import { ApplicationError } from './errors.js';
import type { Tasks } from './tasks.js';

export interface FixedContext {
  pinned: Pinned;
  material: ContextMaterial;
}

/**
 * Reads the guidance that was fixed for a task, together with the settings that
 * hold it. Rejects with `snapshot` if the task refers to other text or versions.
 */
export async function fixedContext(tasks: Pick<Tasks, 'pinned'>, task: Task): Promise<FixedContext> {
  const pinned = await tasks.pinned(task);
  const { context: stages, context_record: record, versions = [] } = pinned;
  // The origins stay behind, because they can name a directory of this host.
  const material: ContextMaterial = { digest: digest(stages), stages, versions, ...(record && { record }) };
  const { context_digest, context_versions = [] } = task;
  if (material.digest !== context_digest || digest(versions) !== digest(context_versions)) {
    throw new ApplicationError('snapshot');
  }
  return { pinned, material };
}
