import type { Report } from '@sacty/contracts/automation';
import type { Creator, Task } from '@sacty/contracts/task';
import { newId } from '@sacty/contracts/digest';
import { isStoreError } from '@sacty/contracts/store';
import { ApplicationError, callPort } from '../errors.js';
import type { Dependencies } from '../service.js';
import { membersOf } from '../bundles/read.js';
import { book, updateIndex } from './registry.js';
import { completed, finished } from './requests.js';
import { refreshTicket } from './tickets.js';

function summary(task: Task, marker: string, links: string[]): string {
  const clean = (line: string) =>
    line
      .replace(/[<>{}[\]@!*_|\\]/g, ' ')
      .replaceAll('://', '：//')
      .replace(/\s+/g, ' ')
      .slice(0, 300);
  return [
    'Sacty · ' + clean(task.input.title),
    clean(task.candidate?.summary ?? task.outputs?.at(-1)?.title ?? '成果を確認できます'),
    'Sacty #' + task.id,
    task.published_url,
    ...links,
    '[Sacty result ' + marker + ']',
  ]
    .filter(Boolean)
    .join('\n');
}
/** Only this path may send a ticket result. The ledger is saved before making an external request. */
export async function report(
  deps: Dependencies,
  id: string,
  revision: number,
  by?: Creator,
  signal?: AbortSignal,
  missing = false,
): Promise<Task> {
  let stored = await deps.tasks.get(id);
  const task = stored.task,
    source = task.origin?.ticket;
  if (!source?.report || task.revision !== revision || !completed(task))
    throw new ApplicationError('conflict', '通知可能な完了済みの依頼を指定してください');
  const before = task.jira_report;
  if (before?.status === 'sent' || (!by && before?.status === 'refused')) return task;
  const key = before?.key ?? newId();
  const links =
    task.bundle && !before
      ? (await membersOf(deps, task)).flatMap(({ task: member }) =>
          member.member?.role === 'change' && member.pr_status === 'merged' && member.published_url
            ? [member.input.target + ' · ' + member.published_url]
            : [],
        )
      : [];
  const message = before?.message ?? summary(task, key, links);
  const confirmed = async (intent: Report, detail: string) => {
    stored = await deps.tasks.save(
      stored,
      { ...stored.task, jira_report: intent },
      { by, event: { kind: 'jira_report', detail } },
    );
    return stored.task;
  };
  let target: Awaited<ReturnType<typeof refreshTicket>>;
  let actor: string;
  try {
    target = await refreshTicket(deps, task, signal);
    actor = await callPort(() => target.api.actor(target.site, signal), signal);
    if (before?.actor && actor !== before.actor)
      throw new ApplicationError('scope', '通知したアカウントと同じ接続で照合してください');
  } catch (error) {
    signal?.throwIfAborted();
    if (by || isStoreError(error, 'database')) throw error;
    const problem = '元のチケットまたは接続を確認できません。設定と接続先を確認してください';
    const pending: Report = before ?? { status: 'deferred', at: deps.now(), actor: '', key, message };
    return confirmed({ ...pending, checked: deps.now(), problem }, problem);
  }
  const { site, api } = target;
  const mayResend = missing && by && before?.status === 'unknown' && deps.now() - before.at >= 600_000;
  if (missing && !mayResend)
    throw new ApplicationError('conflict', '反映不明の通知は10分待ってから、元のチケットを確認してください');
  if (mayResend) {
    const found = await callPort(() => api.find(site, source.id, message, actor, signal), signal);
    if (found)
      return confirmed(
        { ...before, status: 'sent', problem: undefined, id: found },
        '再送前に Jira で元の通知を確認しました',
      );
  }
  let intent: Report = before ?? { status: 'sending', actor, key, message, at: deps.now() };
  if (!before || before.status === 'deferred' || before.status === 'refused' || mayResend) {
    intent = { actor, key, message, status: 'sending', at: deps.now() };
    signal?.throwIfAborted();
    await confirmed(
      intent,
      mayResend ? '未反映の確認を受け、同じ通知を再送します' : '元の Jira チケットへの結果通知を記録しました',
    );
    try {
      await api.post(site, source.id, message, signal);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'refused')
        return confirmed(
          { ...intent, status: 'refused' },
          'Jira が結果通知を拒否しました。設定を確認して通知だけを再試行できます',
        );
    }
  }
  const timeout = AbortSignal.timeout(20_000);
  let found: string | undefined;
  try {
    found = await api.find(site, source.id, message, actor, timeout);
  } catch {
    /* A read failure cannot establish whether Jira accepted the write. */
  }
  if (!found && intent.status === 'unknown' && intent.checked !== undefined) return stored.task;
  return confirmed(
    {
      ...intent,
      status: found ? 'sent' : 'unknown',
      id: found,
      problem: undefined,
      checked: before?.status === 'unknown' ? deps.now() : undefined,
    },
    found ? 'Jira で結果通知を確認しました' : '結果通知の反映を確認できません。再送せず照合します',
  );
}
export async function notifyCompleted(deps: Dependencies, signal?: AbortSignal, force = false) {
  const db = book(deps);
  const ids = (await db.read('index', 'reports'))?.body.ids ?? [];
  for (const key of ids) {
    signal?.throwIfAborted();
    try {
      const found = await deps.tasks.find(key);
      if (!found || !finished(found.task)) continue;
      const task = found.task;
      if (!completed(task) || !task.origin?.ticket?.report || task.jira_report?.status === 'sent')
        await updateIndex(db, 'reports', key, false);
      else {
        const r = task.jira_report;
        if (r?.status === 'refused') continue;
        if (
          !force &&
          r &&
          ((r.status === 'unknown' && r.checked !== undefined) ||
            (r.status === 'deferred' && r.checked !== undefined && r.checked - r.at > 600000) ||
            deps.now() - (r.checked ?? r.at) < (r.status === 'sending' ? 180000 : 120000))
        )
          continue;
        await report(deps, task.id, task.revision, undefined, signal);
      }
    } catch (error) {
      if (isStoreError(error, 'database')) throw error;
      // Outages in the optional notification must not stop accepting unrelated work.
    }
  }
}
