'use client';
import { useState } from 'react';
import { CalendarDays, Clock3, Pause, Play, RefreshCw } from 'lucide-react';
import type { Activity, RuleAction, RuleView } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import { say } from '@/lib/locale';
import { Admin, card, dateTime, note } from './shared';
import type { Api } from '@/lib/api';

interface Props {
  rules: RuleView[];
  api: Api;
  run: (fn: () => Promise<void>) => void;
  busy: boolean;
  select: (id: string) => void;
}
function activity(row: Activity) {
  const english: Record<Activity['status'], string> = {
    accepted: 'Request accepted',
    skipped: 'Skipped',
    changed: 'Updated at source. Original request preserved.',
    failed: 'Check failed',
    paused: 'Paused',
    resumed: 'Resumed',
    checked: 'Checked',
    posted: 'Comment posted',
    reconciled: 'Publication checked',
    waiting: 'Waiting for a repository selection',
  };
  return say(
    row.detail,
    english[row.status] +
      (row.detail.includes('未完了')
        ? ' · Previous request still active'
        : row.detail.includes('取り消し')
          ? ' · Request canceled'
          : ''),
  );
}
function RuleCard({ rule, api, busy, run, select }: Omit<Props, 'rules'> & { rule: RuleView }) {
  const { subscription: sub, history, paused, upcoming, claim } = rule;
  const [admin, setAdmin] = useState('');
  const external = sub.kind !== 'schedule';
  const title =
    sub.kind === 'schedule'
      ? sub.title
      : sub.kind === 'github'
        ? (sub.event === 'review-request'
            ? say('レビュー依頼', 'Review request')
            : sub.event === 'issue-label'
              ? 'Issue'
              : 'PR') +
          ' · ' +
          sub.match
        : sub.site + ' · ' + sub.space;
  const zone = sub.kind === 'schedule' ? sub.calendar.zone : undefined;
  const paths = [sub.project, sub.target].filter(Boolean).join(' / ');
  const change = (action: RuleAction['action']) =>
    run(async () => {
      const body: RuleAction = { id: rule.id, revision: rule.revision, action };
      await api.post<RuleView>(external ? '/api/admin/intake/action' : '/api/intake/action', body, { admin });
      setAdmin('');
    });
  const pausedNow = paused !== undefined;
  const latest = rule.latest;
  return (
    <article className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h4 className="font-semibold wrap-anywhere">{title}</h4>
          <div className={note}>
            {paths} · {rule.registered.name}
          </div>
        </div>
        <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium">
          {pausedNow
            ? say('休止中', 'Paused')
            : claim
              ? say('確認中', 'Checking')
              : rule.problem
                ? say('要確認', 'Needs attention')
                : say('有効', 'Active')}
        </span>
      </div>
      {rule.problem && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {say(rule.problem, 'This rule needs attention. Check the connection and the intake conditions.')}
        </p>
      )}
      {sub.kind === 'schedule' ? (
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-muted-foreground">
            <CalendarDays className="size-4" />
            {say('次回', 'Next run')} · {zone}
          </div>
          {!pausedNow && (
            <p className="font-medium tabular-nums">
              {dateTime(
                rule.delayed_slot !== undefined && rule.next_check ? rule.next_check : upcoming[0],
                zone,
              )}
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-primary">
              {say('依頼と予定を表示', 'Request and upcoming runs')}
            </summary>
            <p className="mt-2 wrap-anywhere whitespace-pre-wrap">{sub.request}</p>
            {upcoming.map((t) => (
              <p key={t}>{dateTime(t, zone)}</p>
            ))}
          </details>
        </div>
      ) : (
        <div className="space-y-1 wrap-anywhere">
          <p>
            {say('信頼する依頼元', 'Trusted sources')} · {sub.actors.join(', ')}
          </p>
          {sub.kind === 'jira' && <p>{[sub.label, sub.query].filter(Boolean).join(' · ')}</p>}
          <p className={note}>
            {sub.kind === 'jira' && sub.report
              ? say('完了時に Jira に通知', 'Notify Jira on completion')
              : sub.kind === 'github' && sub.post
                ? say('採用した指摘を自動投稿', 'Post selected findings automatically')
                : say('自動投稿なし', 'No automatic posts')}
          </p>
        </div>
      )}
      {latest && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => select(latest)}>
          {say('直近の依頼を開く', 'Open latest request')}
        </Button>
      )}
      <div className="space-y-2 border-t pt-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Clock3 className="size-3.5" />
          {rule.checked
            ? say('最終確認', 'Last checked') + ' ' + dateTime(rule.checked)
            : say('初回の確認待ち', 'First check pending')}
        </div>
        <p className="wrap-anywhere" role="status">
          {history[0] && activity(history[0])}
        </p>
        <details>
          <summary className="cursor-pointer text-primary">{say('履歴と操作', 'History & controls')}</summary>
          <div className="mt-3 space-y-4">
            {external && <Admin value={admin} onChange={setAdmin} />}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy || (external && !admin)}
                onClick={() => change(pausedNow ? 'resume' : 'pause')}
              >
                {pausedNow ? <Play /> : <Pause />}
                {pausedNow ? say('再開', 'Resume') : say('休止', 'Pause')}
              </Button>
              {!pausedNow && (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={busy || (external && !admin)}
                  onClick={() => change(external ? 'scan' : 'run')}
                >
                  <RefreshCw />
                  {external ? say('今すぐ確認', 'Check now') : say('今すぐ1回試す', 'Run once now')}
                </Button>
              )}
            </div>
            <ol className="max-h-80 space-y-3 overflow-y-auto">
              {history.map((row, i) => (
                <li key={row.at + '-' + i} className="space-y-1 wrap-anywhere">
                  <div className="text-xs text-muted-foreground">
                    {dateTime(row.at)} · {row.key} {row.actor?.name}
                  </div>
                  <div>
                    {activity(row)}{' '}
                    {row.task && (
                      <button
                        type="button"
                        className="text-primary underline"
                        onClick={() => row.task && select(row.task)}
                      >
                        {say('開く', 'Open')}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </details>
      </div>
    </article>
  );
}
export function RuleList({ rules, ...props }: Props) {
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="font-semibold">
        {say('登録済みの設定', 'Registered rules')} · {rules.length}
      </h3>
      {rules.length ? (
        rules.map((rule) => <RuleCard key={rule.id} rule={rule} {...props} />)
      ) : (
        <p className={note}>
          {say('新しい条件をプレビューしてから有効にできます。', 'Preview a new rule before activating it.')}
        </p>
      )}
    </section>
  );
}
