'use client';
import { useState } from 'react';
import { CalendarClock, Inbox } from 'lucide-react';
import type { TaskDetailProps } from '../detail';
import type { Task } from '@/lib/types';
import type { TicketResult } from '@sacty/contracts/automation';
import { read, say, type Text } from '@/lib/locale';
import { Button } from '@/components/ui/button';
import { card, Check, columns, dateTime, failure, note } from './shared';

export function SourcePanel({ api, detail: { task, source_edit: change }, refresh, select }: TaskDetailProps) {
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const [problem, setProblem] = useState<Text | string>();
  const { origin, jira_report: report } = task;
  const ticket = origin?.ticket;
  const slot = origin?.slot;
  const retry =
    task.state === 'canceled' && !!(ticket || task.input.issue) && !task.published_url && !task.pr_previous;
  const canReport =
    ticket?.report &&
    (task.state === 'delivered' ||
      (task.state === 'approved' && !task.github && !task.problem) ||
      (task.state === 'published' &&
        (task.pr_status === 'merged' || (!task.pr_first && task.pr_status !== 'closed'))));
  if (!ticket && !origin?.rule && !change && !retry) return null;
  const label = {
    sent: say('Jira に通知しました', 'Result posted to Jira'),
    sending: say('Jira への通知を確認中', 'Checking Jira notification'),
    unknown: say(
      '通知の反映が不明です。自動再送はしません。',
      'Delivery is uncertain. Sacty will not resend automatically.',
    ),
    refused: say(
      'Jira が通知を拒否しました。権限を確認してください。',
      'Jira refused the comment. Check permissions.',
    ),
    deferred: say('接続を確認できず、通知を保留しました。', 'Delivery on hold. Check the connection.'),
  };
  async function act(action: 'retry' | 'jira-report' | 'jira-resend') {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      if (action === 'retry' && ticket) {
        const result = await api.post<TicketResult>('/api/jira', {
          site: ticket.site,
          ticket: ticket.key,
          retry: task.id,
          project: task.input.project,
          target: task.input.target,
          backend: task.input.backend,
          report: ticket.report,
        });
        if ('task' in result) select(result.task.id);
        else refresh();
      } else {
        const next = await api.post<Task>(
          '/api/tasks/' + task.id + '/' + (action === 'retry' ? 'issue-retry' : action),
          { revision: task.revision },
        );
        if (action === 'retry') select(next.id);
        else refresh();
      }
    } catch (error) {
      setProblem(failure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={card}>
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        {slot !== undefined ? (
          <CalendarClock className="size-4 text-primary" />
        ) : (
          <Inbox className="size-4 text-primary" />
        )}
        {ticket ? (
          <a href={ticket.url} target="_blank" rel="noreferrer" className="text-primary underline">
            {ticket.key}
          </a>
        ) : slot !== undefined ? (
          say('定期実行', 'Schedule') + ' · ' + dateTime(slot)
        ) : (
          say('GitHub からの受付', 'GitHub intake')
        )}
        {origin?.actor && (
          <span className={note}>
            {ticket ? say('報告者', 'Reporter') : say('依頼元', 'Triggered by')} · {origin.actor}
          </span>
        )}
      </h3>
      {origin?.shortened && (
        <p role="status">
          {say(
            '一部の情報が本文にまとまっているか、省略されています。元のチケットで条件を確認してください。',
            'Some content was shortened or kept in the description. Check the original conditions in Jira.',
          )}
        </p>
      )}
      {change && (
        <details>
          <summary className="cursor-pointer font-medium text-primary">
            {say(
              '依頼元の更新を比較（受付内容は変更していません）',
              'Compare source changes (original request unchanged)',
            )}
          </summary>
          <div className={'mt-3 ' + columns}>
            {[
              { label: say('受付時', 'At intake'), value: task.input },
              { label: say('更新後', 'Updated') + ' · ' + dateTime(change.at), value: change },
            ].map(({ label, value }) => (
              <div key={label} className="min-w-0 space-y-2">
                <strong>{label}</strong>
                <div className="max-h-64 overflow-auto rounded-md bg-muted p-3 wrap-anywhere whitespace-pre-wrap">
                  {value.title}
                  {'\n'}
                  {value.request}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
      {ticket && (
        <p className={note}>
          {report
            ? label[report.status]
            : !ticket.report
              ? say('Jira への結果通知なし', 'Jira result notifications off')
              : canReport
                ? say('結果通知待ち', 'Waiting to notify Jira')
                : say(
                    '完了後、このチケットに結果を通知します。',
                    'This ticket will receive the result on completion.',
                  )}
        </p>
      )}
      {report?.problem && (
        <p role="alert">{say(report.problem, 'Check the connection and original ticket before retrying.')}</p>
      )}
      {canReport && report?.status !== 'sent' && (
        <div className="space-y-3">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('jira-report')}>
            {report?.status === 'unknown' || report?.status === 'sending'
              ? say('投稿を照合', 'Check for the comment')
              : say('結果だけを通知', 'Send result only')}
          </Button>
          {report?.status === 'unknown' && (
            <details>
              <summary className="cursor-pointer text-primary">
                {say('通知が見つからない場合', 'If the comment is missing')}
              </summary>
              <div className="mt-3 space-y-2">
                <Check checked={missing} onChange={setMissing}>
                  {say(
                    'チケットに通知がないことを確認しました。最初の送信から10分後以降に再送します。',
                    'I checked the ticket and the comment is missing. Allow at least ten minutes after the first attempt.',
                  )}
                </Check>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !missing}
                  onClick={() => void act('jira-resend')}
                >
                  {say('照合してから再送', 'Check again and resend')}
                </Button>
              </div>
            </details>
          )}
        </div>
      )}
      {retry && (
        <Button disabled={busy} variant="outline" size="sm" onClick={() => void act('retry')}>
          {say('最新の内容で新しく依頼する', 'Retry as a new request with current content')}
        </Button>
      )}
      {problem && (
        <p role="alert" className="text-destructive">
          {read(problem)}
        </p>
      )}
    </section>
  );
}
