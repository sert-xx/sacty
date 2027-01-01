import type { Project } from '@sacty/contracts/config';
import type { Object as StoredObject } from '@sacty/contracts/store';
import { unregisteredInspection } from '@sacty/domain/project';

import { addInspection } from '../outputs.js';
import type { NewTask } from '../tasks.js';

/** A new task, with an explanation of its first step. */
interface Accepted {
  task: NewTask;
  detail: string;
  objects: StoredObject[];
}

/**
 * Leads a requested inspection to the registered checks. Without any, the task
 * already ends with a report that nothing was checked, and no agent stands in.
 */
export function acceptInspection(
  accepted: NewTask,
  { inspections = [] }: Pick<Project, 'inspections'>,
): Accepted {
  if (inspections.length > 0) {
    const detail = '依頼された点検に、運用者が登録した検査を使います。';
    const task: NewTask = { ...accepted, stage: 'verify', inspecting: true, route_reason: detail };
    return { task, detail, objects: [] };
  }
  const task: NewTask = {
    ...accepted,
    state: 'delivered',
    route_reason: '点検を選びましたが、このプロジェクトには検査の登録がありません。',
  };
  const report = unregisteredInspection();
  const artifact = addInspection(task, report);
  return { task, detail: report.summary, objects: [artifact] };
}
