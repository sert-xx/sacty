import { setImmediate as nextTurn } from 'node:timers/promises';

import { DamagedTaskError } from '@sacty/contracts/store';
import type { DamagedTask, OlderTasks, Task, TaskRow } from '@sacty/contracts/task';

import type { Dependencies, Records } from '../service.js';
import { standingOf } from './standing.js';

type RowDependencies = Pick<Dependencies, 'tasks' | 'store' | 'now'>;

/** The most entries in one part of the older tasks. */
const maxPart = 100;
/** The most tasks that one part reads. A group can be rare, and nobody should wait for all tasks at once. */
const maxRead = 200;

/**
 * Lists the tasks for polling. Only a task with a new revision is read again,
 * and a damaged one every time, because a repair keeps its revision. Neither
 * the rows nor the memory between two calls hold the text of a request.
 */
export function listRows(deps: RowDependencies): Records['rows'] {
  let known = new Map<string, TaskRow>();

  return async (limit, signal) => {
    const rows: (TaskRow | DamagedTask)[] = [];
    const intact = new Map<string, TaskRow>();
    for (const { id, revision } of await deps.store.revisions(limit)) {
      signal?.throwIfAborted();
      const last = known.get(id);
      // Only while a task is being published, time alone changes its row.
      const current = last?.revision === revision && last.state !== 'publishing';
      const row = current ? last : await readRow(deps, id);
      rows.push(row);
      if (!('damaged' in row)) intact.set(id, row);
    }
    known = intact;
    return rows;
  };
}

/**
 * Lists the tasks behind a place in that list, in parts and only on request. The group
 * is not a column of the store, so the others are read and left out. A damaged task has
 * no group that anybody could tell, so it is always named.
 */
export function listOlder(deps: RowDependencies): Records['olderRows'] {
  return async (after, group, signal) => {
    // One more than can be read tells whether anything is left.
    const places = await deps.store.positions(maxRead + 1, after);
    const rows: OlderTasks['rows'] = [];
    let read = 0;
    for (const { id } of places.slice(0, maxRead)) {
      if (rows.length === maxPart) break;
      // A local store answers without giving way. Other requests, and the end of this one,
      // would otherwise wait for all of the reads.
      await nextTurn();
      signal?.throwIfAborted();
      const row = await readRow(deps, id);
      if ('damaged' in row || group === undefined || row.standing?.group === group) rows.push(row);
      read += 1;
    }
    // From the places as they were found. A task that has changed since is at the front by now.
    return read < places.length ? { rows, next: places[read - 1] } : { rows };
  };
}

async function readRow({ now, tasks }: RowDependencies, id: string): Promise<TaskRow | DamagedTask> {
  try {
    return rowOf((await tasks.get(id)).task, now());
  } catch (error) {
    if (error instanceof DamagedTaskError) return error.task;
    throw error;
  }
}

function rowOf(task: Task, now: number): TaskRow {
  const { input, outputs = [], created_by } = task;
  const row: TaskRow = {
    id: task.id,
    title: input.title,
    ...(task.bundle && { targets: task.bundle.members.map((m) => m.target) }),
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
    standing: standingOf(task, now),
  };
  if (created_by !== undefined) row.created_by = created_by;
  if (task.pr_first === true) {
    row.pr_first = true;
    if (task.pr_status !== undefined) row.pr_status = task.pr_status;
    if (replacesPublished(task)) row.pr_updated = true;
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

/**
 * Whether the published commit follows another published one. Every revision removes
 * `pr_head` until GitHub has shown its version, so a revision in progress does not count.
 * One that brings back the published content keeps the commit, and does not count either.
 */
function replacesPublished({ pr_head: head, pr_previous: previous }: Task): boolean {
  return head !== undefined && previous !== undefined && head !== previous;
}
