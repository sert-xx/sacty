'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ClipboardCheck, RefreshCw } from 'lucide-react';
import type { AuditAction, AuditView, Delivery } from '@sacty/contracts/audit';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { read, say, text, type Text } from '@/lib/locale';
import type { TaskDetailProps } from '../detail';
import { amountText } from '../detail/cost';
import { card, note, PickOne, dateTime, failure } from '../automation/shared';
import { Field } from '../resources/parts';
import { description, analysisLabel, headline, traces, pending, followUp } from './model';
import { Evidence } from './evidence';

type Props = TaskDetailProps & { delivery: Delivery };

export function AuditPanel(props: Props) {
  const [edition, setEdition] = useState(props.delivery.revision);
  return <Edition key={edition} {...props} edition={edition} show={setEdition} />;
}

function Edition(props: Props & { edition: number; show: (revision: number) => void }) {
  const { api, detail, delivery, edition, show, notify, onNew } = props;
  const { task } = detail;
  const path = '/api/tasks/' + encodeURIComponent(task.id) + '/audit';
  const [audit, setAudit] = useState<AuditView>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<Text | string>();
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState(edition !== delivery.revision);
  const [mode, setMode] = useState<'report' | 'assess'>();
  const [written, setWritten] = useState('');
  const [picked, setPicked] = useState('');
  const [choice, setChoice] = useState<'keep' | 'dismiss'>('keep');
  const [stale, setStale] = useState(false);
  const [seen, setSeen] = useState<number>();
  const changedWhileOpen = !!mode && seen !== audit?.revision;
  // A receipt is updated independently of the task. Never reload its parent or discard a draft.
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const data = await api.get<AuditView | null>(path + '?delivery=' + edition, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!data) throw new Error();
        setAudit((previous) => (previous && previous.revision > data.revision ? previous : data));
        setStale(false);
        if (pending(data)) timer = setTimeout(() => void load(), open ? 3000 : 12000);
      } catch (error) {
        if (!controller.signal.aborted) {
          setIssue(failure(error));
          setStale(true);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, path, edition, refresh, busy, open]);

  const save = async (action: AuditAction) => {
    if (busy || stale) return;
    setIssue(undefined);
    setBusy(true);
    try {
      const updated = await api.post<AuditView>(path, action);
      setAudit(updated);
      setMode(undefined);
      setWritten('');
      setPicked('');
      notify(text('監査記録を更新しました', 'Audit record updated'));
    } catch (error) {
      setIssue(failure(error));
      setStale(true);
    } finally {
      setBusy(false);
    }
  };
  const choose = (next: typeof mode) => {
    setMode(next);
    setSeen(audit?.revision);
    setWritten('');
    setPicked('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!audit || !mode || !written.trim() || changedWhileOpen || busy || stale) return;
    const common = { revision: audit.revision, delivery: edition };
    if (mode === 'report') {
      const [owner, ref] = picked.split('/');
      void save({ ...common, kind: 'report', note: written, ...(picked && { task: owner, ref }) });
    } else void save({ ...common, kind: 'assess', choice, reason: written });
  };

  const { scan, reports = [], assessments = [], advice } = audit ?? {};
  const attention = !!(scan?.findings.length || reports.length);
  const refs = audit ? traces(audit) : [];
  const latestAssessment = assessments.at(-1);
  const newReport = reports.length > (latestAssessment?.reports ?? 0);
  const lateReport = advice?.state === 'received' && reports.length > (advice.reportCount ?? 0);
  return (
    <section className={card} aria-label={say('完了監査', 'Delivery audit')}>
      <button
        type="button"
        aria-label={say('完了監査', 'Delivery audit')}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setOpen(!open)}
      >
        <ClipboardCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <strong>{say('完了監査', 'Delivery audit')}</strong>
          <span className={attention ? 'font-medium text-foreground' : note}>
            {audit
              ? headline(audit)
              : issue
                ? say('読み取れません', 'Unavailable')
                : say('読み込み中…', 'Loading…')}
          </span>
        </span>
        <ChevronDown className={open ? 'size-4 rotate-180' : 'size-4'} aria-hidden="true" />
      </button>
      {open && (
        <div className="space-y-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <span className={note}>
              {say(`納品版 ${edition}`, `Delivery r${edition}`)}{' '}
              {audit && ' · ' + say(`監査版 ${audit.revision}`, `Audit r${audit.revision}`)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setIssue(undefined);
                setRefresh((n) => n + 1);
              }}
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              {say('読み直す', 'Reload')}
            </Button>
            {audit?.delivery.previous && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !!written}
                onClick={() => show(audit.delivery.previous!)}
              >
                {say('前の納品版', 'Previous delivery')}
              </Button>
            )}
            {edition !== delivery.revision && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !!written}
                onClick={() => show(delivery.revision)}
              >
                {say('最新の納品版', 'Latest delivery')}
              </Button>
            )}
          </div>
          {issue && (
            <p role="alert" className="text-destructive">
              {typeof issue === 'string' ? issue : read(issue)}
            </p>
          )}
          {audit && (
            <>
              {!audit.current && (
                <p className={note}>
                  {say('以前の納品版の記録です。', 'This record refers to a past delivery.')}
                </p>
              )}
              <p className={note}>
                {say(
                  '当時の記録を点検します。納品や承認の状態は変わりません。',
                  'Checks the records from that delivery. Delivery and approval stay unchanged.',
                )}
              </p>
              {(audit.delivery.head || audit.delivery.digest) && (
                <details className={note}>
                  <summary className="cursor-pointer">
                    {audit.delivery.head
                      ? say('PR のコミット', 'PR commit')
                      : say('成果の識別値', 'Result digest')}{' '}
                    <code>{(audit.delivery.head ?? audit.delivery.digest)?.slice(0, 12)}</code>
                  </summary>
                  <dl className="mt-2 space-y-1">
                    {audit.delivery.head && (
                      <>
                        <dt>{say('PR のコミット', 'PR commit')}</dt>
                        <dd className="font-mono text-xs">{audit.delivery.head}</dd>
                      </>
                    )}
                    {audit.delivery.digest && (
                      <>
                        <dt>{say('検証した成果の識別値', 'Recorded result digest')}</dt>
                        <dd className="font-mono text-xs">{audit.delivery.digest}</dd>
                      </>
                    )}
                  </dl>
                </details>
              )}
              {scan && (
                <ul className="space-y-1">
                  {[...scan.findings, ...scan.gaps].map((item, index) => {
                    const target = task.bundle?.members.find((member) => member.id === item.task)?.target;
                    return (
                      <li key={index} className="list-disc ms-4">
                        {target && target + ' · '}
                        {description(item.code)} {item.ref ?? (item.revision ? 'r' + item.revision : '')}
                      </li>
                    );
                  })}
                </ul>
              )}
              {reports.map((item, i) => (
                <blockquote key={i} className="space-y-1 border-s-2 px-3">
                  <p className={note}>
                    {item.by.name || item.by.id} · {dateTime(item.at)}{' '}
                    {task.bundle?.members.find((m) => m.id === item.task)?.target} {item.ref}
                  </p>
                  <p className="whitespace-pre-wrap">{item.note}</p>
                </blockquote>
              ))}
              {[...(audit.prior ?? []), ...(advice ? [advice] : [])].map((entry) => {
                const { cost } = entry;
                return (
                  <section key={entry.attempt} className="space-y-2 rounded-lg bg-muted/60 p-3">
                    <h4 className="font-semibold">{analysisLabel(entry.state)}</h4>
                    {entry.reportCount !== undefined && reports.length > 0 && (
                      <p className={note}>
                        {say(
                          `対象の報告 ${entry.reportCount}/${reports.length}件`,
                          `Reports covered · ${entry.reportCount}/${reports.length}`,
                        )}
                      </p>
                    )}
                    {entry.cause && <p>{entry.cause}</p>}
                    {entry.improvement && <p className="whitespace-pre-wrap">{entry.improvement}</p>}
                    {entry.limits?.map((line, index) => (
                      <p key={index} className={note}>
                        {line}
                      </p>
                    ))}
                    {cost && (
                      <p className={note}>
                        {say('追加分析の概算', 'Estimated analysis cost')} ·{' '}
                        {amountText({
                          usd: cost.usd,
                          partial: cost.unknown || cost.partial ? true : undefined,
                        })}
                      </p>
                    )}
                  </section>
                );
              })}
              {lateReport && (
                <p className={note}>
                  {say(
                    '分析後の報告はこの結果に含まれません。',
                    'A later report is not covered by this analysis.',
                  )}
                </p>
              )}
              {newReport && (
                <p className="font-medium">{say('新しい報告が未判定です', 'A new report needs a decision')}</p>
              )}
              {audit.current && !pending(audit) && scan?.gaps.some((g) => g.code === 'missing_evidence') && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || stale}
                  onClick={() => void save({ kind: 'rescan', revision: audit.revision, delivery: edition })}
                >
                  {say('原典の復旧後に再点検', 'Recheck restored records')}
                </Button>
              )}
              {advice?.state === 'cleanup' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || stale}
                  onClick={() => void save({ kind: 'cleanup', revision: audit.revision, delivery: edition })}
                >
                  {say('分析環境を回収', 'Clean up analysis environment')}
                </Button>
              )}
              {advice && audit.current && (lateReport || ['failed', 'unavailable'].includes(advice.state)) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || stale}
                  onClick={() => void save({ kind: 'retry', revision: audit.revision, delivery: edition })}
                >
                  {say('分析を再依頼（追加費用あり）', 'Retry analysis (additional cost)')}
                </Button>
              )}
              <Evidence {...props} audit={audit} />
              {assessments.map((a, i) => (
                <div key={i} className="space-y-1">
                  <p className={note}>
                    {a.by.name || a.by.id} · {dateTime(a.at)}
                  </p>
                  <p>
                    <strong>
                      {a.choice === 'keep'
                        ? say('改善候補に残す', 'Keep for follow-up')
                        : say('見送り', 'Dismissed')}
                    </strong>{' '}
                    · {a.reason}
                  </p>
                </div>
              ))}
              {!mode && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => choose('report')}>
                    {say('不具合を関連付ける', 'Link a problem')}
                  </Button>
                  {scan && attention && (
                    <Button variant="outline" size="sm" onClick={() => choose('assess')}>
                      {say('採否を記録', 'Record a decision')}
                    </Button>
                  )}
                  {!newReport && latestAssessment?.choice === 'keep' && (
                    <Button size="sm" onClick={() => onNew(undefined, undefined, followUp(task, audit))}>
                      {say('次の依頼を下書き', 'Draft a follow-up')}
                    </Button>
                  )}
                </div>
              )}
              {mode && (
                <form onSubmit={submit}>
                  <fieldset disabled={busy} className="min-w-0 space-y-3">
                    {mode === 'report' && refs.length > 0 && (
                      <PickOne
                        label={say('関連する原典', 'Related record')}
                        value={picked}
                        onChange={setPicked}
                      >
                        <option value="">{say('納品版全体', 'Whole delivery')}</option>
                        {refs.map((r) => (
                          <option key={r.task + r.ref} value={r.task + '/' + r.ref}>
                            {task.bundle?.members.find((m) => m.id === r.task)?.target} {r.ref}
                          </option>
                        ))}
                      </PickOne>
                    )}
                    {mode === 'assess' && (
                      <PickOne
                        label={say('改善候補の扱い', 'Follow-up decision')}
                        value={choice}
                        onChange={(v) => setChoice(v === 'keep' ? 'keep' : 'dismiss')}
                      >
                        <option value="keep">{say('改善候補に残す', 'Keep for follow-up')}</option>
                        <option value="dismiss">{say('今回は見送る', 'Dismiss for now')}</option>
                      </PickOne>
                    )}
                    <Field
                      label={
                        mode === 'report'
                          ? say('再現条件と実際の結果', 'Steps to reproduce and outcome')
                          : say('判断の理由', 'Reason for this decision')
                      }
                      hint={
                        mode === 'report'
                          ? say(
                              '報告を履歴に保存します。AIには分類、件数、記録の番号と、前回の納品までに行った検証かどうかを伝えます。',
                              'The report stays with the task. The AI receives categories, counts, record numbers and whether a check predates this delivery cycle.',
                            )
                          : say(
                              'ルールの変更や新しい依頼は自動では行いません。',
                              'This will not change rules or start new work.',
                            )
                      }
                    >
                      {(field) => (
                        <Textarea
                          {...field}
                          value={written}
                          required
                          maxLength={mode === 'report' ? 1000 : 600}
                          onChange={(e) => setWritten(e.target.value)}
                        />
                      )}
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      {changedWhileOpen && (
                        <div role="alert" className="w-full space-y-2">
                          <p>
                            {say(
                              '入力中に監査記録が更新されました。最新の内容を確認してください。',
                              'The audit changed while you were writing. Check the latest records before saving.',
                            )}
                          </p>
                          <Button
                            variant="outline"
                            type="button"
                            size="sm"
                            disabled={stale}
                            onClick={() => {
                              setSeen(audit.revision);
                              setIssue(undefined);
                            }}
                          >
                            {say('更新内容を確認しました', 'I checked the update')}
                          </Button>
                        </div>
                      )}
                      <Button type="submit" size="sm" disabled={!written.trim() || stale || changedWhileOpen}>
                        {mode === 'report'
                          ? say('報告を保存', 'Save report')
                          : say('判断を保存', 'Save decision')}
                      </Button>
                      <Button variant="ghost" size="sm" type="button" onClick={() => choose(undefined)}>
                        {say('キャンセル', 'Cancel')}
                      </Button>
                    </div>
                  </fieldset>
                </form>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
