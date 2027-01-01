import type { Creator, Task } from '@sacty/contracts/task';
import { stop } from '../decisions/progress.js';
import { identified } from '../person.js';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { membersOf } from './read.js';

type Deps = Pick<Dependencies, 'tasks'>;
const warning =
  '受付済みの処理を停止します。作成済みの PR は閉じません。すでに送信した処理は反映されることがあるので GitHub も確認してください';

/** The durable intent fences new publications even before cleanup reaches each member. */
export async function cancelBundle(deps: Deps, stored: StoredTask, by: Creator) {
  const { task } = stored;
  const next = structuredClone(task);
  const bundle = next.bundle;
  if (!bundle || bundle.stopping) throw new ApplicationError('action');
  bundle.stopping = identified(by);
  bundle.issue = warning;
  if (bundle.pending) {
    bundle.pending.faults = 0;
    delete bundle.pending.not_before;
    next.state = 'cleaning';
  } else {
    if (task.active || task.workspace) {
      stop({ task, next, action: { kind: 'cancel', revision: task.revision } });
      next.after = 'coordinating';
    } else next.state = 'coordinating';
  }
  const saved = await deps.tasks.save(stored, next, {
    by,
    event: { kind: 'bundle_stopping', detail: warning },
  });
  await cancelMembers(deps, saved, await membersOf(deps, saved.task), by);
  return (await deps.tasks.get(task.id)).task;
}

export async function cancelMembers(deps: Deps, root: StoredTask, members: StoredTask[], by: Creator) {
  let waiting = false;
  let changed = false;
  for (const member of members) {
    const { task } = member;
    if (task.state === 'publishing') {
      // Do not steal the revision from an in-flight publication. Reconciliation can still read its outcome.
      waiting = true;
      continue;
    }
    if (task.group_stopped) {
      if (task.active || task.state === 'stopping' || task.state === 'cleaning') waiting = true;
      continue;
    }
    const next: Task = structuredClone(task);
    next.group_stopped = true;
    if (!['delivered', 'published', 'canceled'].includes(task.state))
      stop({ task, next, action: { kind: 'cancel', revision: task.revision } });
    if (next.active || next.state === 'stopping' || next.state === 'cleaning') waiting = true;
    await deps.tasks.save(member, next, { by, event: { kind: 'bundle_member_stopped', detail: warning } });
    changed = true;
  }
  if (waiting || root.task.state !== 'coordinating') return changed;
  const next: Task = { ...root.task, state: 'canceled' };
  await deps.tasks.save(root, next, {
    event: {
      kind: 'bundle_canceled',
      detail: '一括依頼を取り消しました。既存の PR とマージ済みの変更はそのままです',
    },
  });
  return true;
}
