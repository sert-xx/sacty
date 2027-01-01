import type { Task } from '@sacty/contracts/task';
import { summarize } from '@sacty/domain/bundles/progress';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';

export async function membersOf({ tasks }: Pick<Dependencies, 'tasks'>, root: Task): Promise<StoredTask[]> {
  if (!root.bundle) throw new ApplicationError('action');
  const rows = [];
  for (const { target, role, id, base } of root.bundle.members) {
    const row = await tasks.get(id);
    const task = row.task;
    if (
      task.member?.parent !== root.id ||
      task.member.role !== role ||
      task.input.target !== target ||
      task.input.project !== root.input.project ||
      task.base !== base ||
      task.bundle ||
      task.definition?.digest !== root.definition?.digest ||
      task.definition?.commit !== root.definition?.commit
    )
      throw new ApplicationError('snapshot');
    rows.push(row);
  }
  return rows;
}

export async function view(deps: Pick<Dependencies, 'tasks'>, task: Task) {
  if (!task.bundle) return;
  return summarize(
    task.bundle,
    (await membersOf(deps, task)).map((r) => r.task),
  );
}
