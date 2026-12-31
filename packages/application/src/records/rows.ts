import { DamagedTaskError } from '@sacty/contracts/store';
import type { DamagedTask, Task, TaskRow } from '@sacty/contracts/task';

import type { Dependencies, Records } from '../service.js';

/**
 * Lists the tasks for polling. Only a task with a new revision is read again,
 * and a damaged one every time, because a repair keeps its revision. Neither
 * the rows nor the memory between two calls hold the text of a request.
 */
export function listRows({ tasks, store }: Pick<Dependencies, 'tasks' | 'store'>): Records['rows'] {
  let known = new Map<string, TaskRow>();

  async function read(id: string): Promise<TaskRow | DamagedTask> {
    try {
      return rowOf((await tasks.get(id)).task);
    } catch (error) {
      if (error instanceof DamagedTaskError) return error.task;
      throw error;
    }
  }

  return async (limit, signal) => {
    const rows: (TaskRow | DamagedTask)[] = [];
    const intact = new Map<string, TaskRow>();
    for (const { id, revision } of await store.revisions(limit)) {
      signal?.throwIfAborted();
      const last = known.get(id);
      const row = last?.revision === revision ? last : await read(id);
      rows.push(row);
      if (!('damaged' in row)) intact.set(id, row);
    }
    known = intact;
    return rows;
  };
}

function rowOf(task: Task): TaskRow {
  const { input, outputs = [], created_by } = task;
  const row: TaskRow = {
    id: task.id,
    title: input.title,
    project: input.project,
    issue: input.issue ?? 0,
    stage: task.stage,
    state: task.state,
    updated: task.updated,
    revision: task.revision,
    demo: task.demo,
    backend: input.backend,
    mode: input.mode,
    has_plan: task.brief !== undefined || task.stage === 'plan',
    reworks: task.reworks,
  };
  if (created_by !== undefined) row.created_by = created_by;
  if (task.pr_first === true) {
    row.pr_first = true;
    if (task.pr_status !== undefined) row.pr_status = task.pr_status;
    if (task.problem !== undefined) row.problem = { code: task.problem.code };
  }
  if (outputs.length > 0) {
    // The title of an output can quote its content.
    row.outputs = outputs.map(({ ref, kind, withdrawn }) =>
      withdrawn ? { ref, kind, withdrawn } : { ref, kind },
    );
  }
  return row;
}
