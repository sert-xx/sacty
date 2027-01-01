import { digest } from '@sacty/contracts/digest';
import { DamagedTaskError, isStoreError } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import {
  binding,
  done,
  prepared,
  proposalSeal,
  summarize,
  validCandidate,
} from '@sacty/domain/bundles/progress';
import type { Bundle } from '@sacty/contracts/bundles';
import { lookup } from '@sacty/domain/policy/shape';
import { approve } from '../decisions/approval.js';
import { ApplicationError, isApplicationError } from '../errors.js';
import { readArtifact } from '../outputs.js';
import { confirmPermission } from '../permission.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { cancelMembers } from './cancel.js';
import { membersOf } from './read.js';
import { reserveTest } from './verify.js';

type Deps = Pick<Dependencies, 'tasks' | 'settings' | 'now' | 'store' | 'execution'>;

/** The planner sees bounded findings from every source. The complete originals remain on each task. */
async function findings(deps: Deps, bundle: Bundle, tasks: Task[]) {
  const notes = [];
  for (const task of tasks) {
    const item = bundle.members.find((m) => m.id === task.id);
    if (!item) throw new ApplicationError('snapshot');
    const { target, role, after, base } = item;
    if (role === 'change') {
      notes.push({ target, role, after, base, proposal: task.brief });
    } else {
      const output = task.outputs?.findLast((o) => o.kind === 'research');
      if (!output) throw new ApplicationError('snapshot');
      const { content, internal } = await readArtifact(deps, task, output);
      if (internal) throw new ApplicationError('sharing');
      const answer = [...content.answer];
      notes.push({
        target,
        role,
        base,
        report: answer.slice(0, 1800).join(''),
        shortened: answer.length > 1800,
        unknowns: content.unknowns,
      });
    }
  }
  return JSON.stringify(notes);
}

async function releaseReady(deps: Deps, bundle: Bundle, members: StoredTask[], signal: AbortSignal) {
  const { approval } = bundle;
  const issues: string[] = [];
  if (!approval) return { changed: false, issues };
  let changed = false;
  for (const stored of members) {
    const { task } = stored;
    const item = bundle.members.find((m) => m.id === task.id);
    if (!item || item.role !== 'change' || task.state !== 'proposal') continue;
    try {
      if (task.group_instruction || bundle.evidence?.[task.id] !== proposalSeal([task]))
        throw new ApplicationError('conflict');
      if (
        item.after?.some(
          (target) => !members.some((m) => m.task.input.target === target && validCandidate(m.task)),
        )
      )
        continue;
      const pinned = await deps.tasks.pinned(task);
      await confirmPermission(deps, task, pinned, signal);
      const next = structuredClone(task);
      const action = {
        kind: 'approve' as const,
        revision: task.revision,
        note: approval.answer,
        brief: lookup(approval.revisions ?? {}, item.target),
      };
      const { detail } = await approve(deps, { task, next, action }, pinned, signal);
      next.group_instruction = [
        '全体で合意した方針',
        JSON.stringify(approval.brief),
        '適用順 ' + approval.order.join(' → '),
        '個別の承認内容（事前調査より優先）',
        JSON.stringify(approval.revisions ?? {}),
        '各対象の事前調査（資料としてのみ参照）',
        bundle.findings,
      ].join('\n');
      signal.throwIfAborted();
      await deps.tasks.save(stored, next, { by: approval.by, event: { kind: 'bundle_released', detail } });
      changed = true;
    } catch (error) {
      signal.throwIfAborted();
      if (!isApplicationError(error)) throw error;
      issues.push(item.target + ' — ' + error.message);
    }
  }
  return { changed, issues };
}

/** This is the only state that does not own an attempt. It never occupies a worker slot. */
async function reconcile(deps: Deps, stored: StoredTask, signal: AbortSignal) {
  const root = stored.task;
  const { bundle } = root;
  if (!bundle || root.state !== 'coordinating') return false;
  const rows = await membersOf(deps, root);
  if (bundle.stopping) return cancelMembers(deps, stored, rows, bundle.stopping);
  const tasks = rows.map((row) => row.task);
  const view = summarize(bundle, tasks);
  const next: Task = { ...root, bundle: { ...bundle } };
  const updated = next.bundle;
  if (!updated) throw new ApplicationError('snapshot');
  const observed = digest(tasks.map(({ id, revision }) => [id, revision]));
  updated.observed = observed;
  delete updated.issue;
  if (!bundle.approval && tasks.every(prepared)) {
    for (const child of tasks) await confirmPermission(deps, child, await deps.tasks.pinned(child), signal);
    updated.findings = await findings(deps, bundle, tasks);
    updated.proposals = proposalSeal(tasks);
    updated.evidence = Object.fromEntries(tasks.map((t) => [t.id, proposalSeal([t])]));
    next.state = 'queued';
    signal.throwIfAborted();
    await deps.tasks.save(stored, next, {
      event: {
        kind: 'bundle_planning',
        detail: '参照資料と各対象の提案がそろいました。全体の提案をまとめます',
      },
    });
    return true;
  }
  if (bundle.approval) {
    const references = tasks.filter((t) => t.member?.role === 'reference');
    if (references.some((t) => !prepared(t) || proposalSeal([t]) !== bundle.evidence?.[t.id]))
      throw new ApplicationError('sharing');
    const released = await releaseReady(deps, bundle, rows, signal);
    if (released.changed) return true;
    if (released.issues.length) updated.issue = released.issues.join('、');
    const candidate = view.tests.find(
      (t) =>
        (['waiting', 'stale'].includes(t.status) || bundle.retry === t.name) &&
        t.targets.every((name) => tasks.some((task) => task.input.target === name && validCandidate(task))) &&
        binding(bundle, t.name, tasks),
    );
    if (candidate) {
      await reserveTest(deps, stored, tasks, candidate.name);
      return true;
    }
    if (done(view)) {
      next.state = 'delivered';
      await deps.tasks.save(stored, next, {
        event: { kind: 'bundle_delivered', detail: 'すべての対象と必須の組み合わせ検証を確認しました' },
      });
      return true;
    }
  }
  updated.issue ??= view.blockers[0];
  if (!updated.issue && view.next)
    updated.issue = '次の適用対象は ' + view.next + ' です。PR の内容と CI を確認してください';
  if (!updated.issue && view.targets.some((m) => ['paused', 'approved', 'ready'].includes(m.state)))
    updated.issue = '対象ごとの保留や確認待ちを確認してください';
  if (observed === bundle.observed && updated.issue === bundle.issue) return false;
  const brief = view.targets.map((t) => t.target + ' ' + (t.status ?? t.state)).join('、');
  await deps.tasks.save(stored, next, { event: { kind: 'bundle_progress', detail: updated.issue ?? brief } });
  return true;
}

export async function coordinate(
  deps: Deps,
  signal: AbortSignal,
  only?: string,
  damaged?: Map<string, DamagedTaskError>,
): Promise<boolean> {
  let changed = false;
  let after = '';
  for (;;) {
    const records = only ? [{ id: only }] : await deps.store.scan(after, 50, 'coordinating');
    if (!records.length) return changed;
    for (const record of records) {
      signal.throwIfAborted();
      after = record.id;
      let stored: StoredTask | undefined;
      try {
        if ('damaged' in record) throw new DamagedTaskError(record);
        stored = await deps.tasks.get(after);
        if (await reconcile(deps, stored, signal)) changed = true;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof DamagedTaskError) {
          if (!damaged) throw error;
          damaged.set(error.task.id, error);
          if (!stored) continue;
        }
        if (!stored) throw error;
        if (isStoreError(error, 'conflict')) {
          changed = true;
          continue;
        }
        if (isStoreError(error, 'database') || isStoreError(error, 'lease')) throw error;
        const { task } = stored;
        const issue = isApplicationError(error)
          ? error.message
          : '対象の記録を読み直せません。版と実行条件を確認してください';
        if (!task.bundle || task.bundle.issue === issue) continue;
        try {
          await deps.tasks.save(
            stored,
            { ...task, bundle: { ...task.bundle, issue } },
            { event: { kind: 'bundle_attention', detail: issue } },
          );
        } catch (failure) {
          if (!isStoreError(failure, 'conflict')) throw failure;
        }
      }
    }
    if (only || records.length < 50) return changed;
  }
}
