import { isStoreError } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { prepared, proposalSeal } from '@sacty/domain/bundles/progress';
import { ApplicationError } from '../errors.js';
import { confirmWithoutAgents } from '../permission.js';
import type { Dependencies } from '../service.js';
import { membersOf } from './read.js';

// A bad linked record must not be reported as corruption of the task that is running.
async function related<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (isStoreError(error, 'damaged') || isStoreError(error, 'not_found')) {
      throw new ApplicationError(
        'sharing',
        '親依頼または関連する対象を読み取れません。保存内容を確認してください',
      );
    }
    throw error;
  }
}

export async function confirmLinked(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  task: Task,
  signal?: AbortSignal,
) {
  if (!task.member && !task.bundle) return;
  const parent = task.member ? (await related(deps.tasks.get(task.member.parent))).task : task;
  const { bundle } = parent;
  if (!bundle || task.group_stopped || bundle.stopping || parent.state === 'canceled')
    throw new ApplicationError('sharing', '親依頼が停止しています');
  // Initial independent research and proposals do not consume any shared findings.
  if (task.member && !task.group_instruction && !bundle.approval && task.state !== 'publishing') return;
  if (task.member && !bundle.approval) throw new ApplicationError('sharing');
  if (!bundle.findings) return;
  const rows = await related(membersOf(deps, parent));
  if (task.member && !rows.some((t) => t.task.id === task.id && task.member?.role === 'change'))
    throw new ApplicationError('sharing');
  for (const { task: ref } of rows) {
    if (ref.member?.role !== 'reference') continue;
    if (!prepared(ref) || bundle.evidence?.[ref.id] !== proposalSeal([ref]))
      throw new ApplicationError('sharing', '参照元の引き継ぎが停止されています');
    await confirmWithoutAgents(deps, ref, await deps.tasks.pinned(ref), signal);
  }
}
