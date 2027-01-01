import { digest } from '@sacty/contracts/digest';
import type { BundleOperations } from '@sacty/contracts/bundles';
import { approvePlan } from '@sacty/domain/bundles/plan';
import { binding, combinationView, proposalSeal, prepared } from '@sacty/domain/bundles/progress';
import { lookup } from '@sacty/domain/policy/shape';
import { checkInput, ApplicationError } from '../errors.js';
import { identified } from '../person.js';
import { confirmPermission } from '../permission.js';
import type { Dependencies } from '../service.js';
import { membersOf } from './read.js';
import { prepareRunner, prepareRunners } from './runners.js';
import { createBundles } from './start.js';

export function bundles(deps: Dependencies): BundleOperations {
  return {
    startBundle: createBundles(deps),
    async approveBundle(id, value, creator, signal) {
      const by = identified(creator);
      const stored = await deps.tasks.get(id);
      const { task } = stored;
      if (task.state !== 'proposal' || !task.bundle || task.bundle.approval || !task.brief || task.unmet)
        throw new ApplicationError('action');
      const members = (await membersOf(deps, task)).map((m) => m.task);
      const approval = checkInput(() => approvePlan(value, task, members));
      if (
        approval.revision !== task.revision ||
        !members.every(prepared) ||
        proposalSeal(members) !== task.bundle.proposals
      )
        throw new ApplicationError('conflict', '提案の根拠が変わりました。対象ごとの状況を再確認してください');
      for (const child of [task, ...members])
        await confirmPermission(deps, child, await deps.tasks.pinned(child), signal);
      const runners = await prepareRunners(deps, task, signal);
      const next = {
        ...task,
        state: 'coordinating' as const,
        brief: approval.brief,
        bundle: { ...task.bundle, runners, approval: { ...approval, by } },
      };
      signal?.throwIfAborted();
      return (
        await deps.tasks.save(stored, next, {
          by,
          event: {
            kind: 'bundle_approved',
            detail: '全体の提案を承認しました。適用順は ' + approval.order.join(' → '),
          },
        })
      ).task;
    },
    async retryCombination(id, revision, name, creator, signal) {
      const by = identified(creator);
      const stored = await deps.tasks.get(id);
      const { task } = stored;
      if (task.revision !== revision) throw new ApplicationError('conflict');
      const bundle = task.bundle;
      if (task.state === 'blocked' && bundle?.pending?.result && bundle.pending.name === name) {
        const pending = { ...bundle.pending, faults: 0 };
        return (
          await deps.tasks.save(
            stored,
            { ...task, state: 'cleaning', bundle: { ...bundle, pending } },
            { by, event: { kind: 'combination_cleanup', detail: name + ' の環境を回収します' } },
          )
        ).task;
      }
      const test = bundle && typeof name === 'string' && lookup(bundle.combinations, name);
      if (task.state !== 'coordinating' || !bundle?.approval || !test || bundle.retry || bundle.pending)
        throw new ApplicationError('action');
      const members = (await membersOf(deps, task)).map((m) => m.task);
      const status = combinationView(bundle, members, name).status;
      if ((status !== 'fail' && status !== 'unavailable') || !binding(bundle, name, members))
        throw new ApplicationError('action');
      const runner = await prepareRunner(deps, task, test, signal);
      const old = lookup(bundle.runners ?? {}, name);
      if (old && digest(old) !== digest(runner))
        throw new ApplicationError('scope', '承認済みの作業環境に戻してから再試行してください');
      const next = {
        ...task,
        bundle: { ...bundle, runners: { ...bundle.runners, [name]: runner }, retry: name },
      };
      return (
        await deps.tasks.save(stored, next, {
          by,
          event: { kind: 'combination_retry', detail: name + ' の検証だけを再試行します' },
        })
      ).task;
    },
  };
}
