'use client';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { Operation, OperationDecision, OperationNotice } from '@sacty/contracts/operations';
import { Button } from '@/components/ui/button';
import { say, read, text, type Text } from '@/lib/locale';
import { card, note, failure } from '../automation/shared';
import type { TaskDetailProps } from '../detail';
import { OperationForm, ValueField } from './start';

function heading(op: Operation) {
  if (op.result)
    return {
      read: say('現在値を確認しました', 'Current value checked'),
      applied: say('更新して再確認しました', 'Update verified'),
      matched: say('現在値は一致しますが、更新者は確認できません', 'Value matches. The writer is unconfirmed.'),
      suggested: say('変更案です。まだ更新していません', 'Draft only. Nothing was written.'),
      unchanged: say(
        '既に指定の値です。書き込みはありません',
        'Already at the requested value. Nothing was written.',
      ),
    }[op.result];
  return {
    inspect: say('現在の値を読み取ります', 'Reading the current value'),
    interpret: say('指示をもとに変更案を作成', 'Drafting a change from the instruction'),
    prepare: say('変更対象と版を確認', 'Checking target and version'),
    pending: say('反映を照合中。再送はしません', 'Checking the result without resending'),
    question: say('書き込む値を指定してください', 'Choose the value to write'),
    retry: say('送信されていません', 'Not sent'),
    done: say('確認終了', 'Finished'),
  }[op.step];
}

const explanations: Record<OperationNotice, string> = {
  edited_page:
    'The page, its location or a draft changed. Restore the exact content and location and resolve any draft before retrying, or register a new dedicated page.',
  changed: 'Choose the value to write after checking the new version.',
  settling: 'Check again ten minutes after the sending deadline. Nothing will be resent.',
  page: 'Publish the dedicated page through the page workflow and verify its current content first.',
  occupied: 'Another operation on this target is still unconfirmed. Reconcile it before retrying.',
  mismatch: 'The target or action changed. Restore the original registration.',
  denied: 'Check the credentials and the permissions granted by the external service.',
  rejected: 'Check the requested value and the connection settings.',
  conflict: 'A concurrent change was detected. The older version will not overwrite it.',
  unknown: 'The write is unconfirmed. Only read-only checks are available.',
  not_sent: 'Could not start the action. Check the connection and the execution environment.',
  not_applied: 'The update did not take effect. You can retry.',
  no_value: 'The draft did not fit the allowed values. Send a more specific request.',
  choose: 'Choose the value to write.',
};

function Notice({ op }: { op: Operation }) {
  if (!op.notice) return null;
  const explanation =
    op.step === 'pending'
      ? say(
          '元の送信を照合するまで、同じ対象の更新は保留します。',
          'Updates to this target are on hold until the first attempt is reconciled.',
        )
      : op.stale
        ? say(
            '別の変更がありました。読み直した内容を確認してから決めてください。',
            'Another change was detected. Review the refreshed value before deciding.',
          )
        : op.step === 'question'
          ? say('返事を受け取るまでは更新しません。', 'The action waits for your reply.')
          : null;
  return (
    <div className="space-y-1 rounded-lg border border-border p-3" role="status">
      {explanation && <p className="font-medium">{explanation}</p>}
      <p className={note}>{op.noticeCode ? say(op.notice, explanations[op.noticeCode]) : op.notice}</p>
    </div>
  );
}

export function OperationPanel(props: TaskDetailProps & { operation: Operation }) {
  const {
    api,
    detail: { task },
    select,
    notify,
    refresh,
    operation: op,
  } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text | string>();
  const [follow, setFollow] = useState(false);
  const [checked, setChecked] = useState(false);
  const waiting = task.state === 'blocked' && !task.active;
  function decide(request: OperationDecision) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void api
      .post('/api/tasks/' + task.id + '/operation', request)
      .then(() => {
        notify(text('操作を記録しました', 'Action recorded'));
        refresh();
      })
      .catch((err) => {
        setError(failure(err));
        notify(failure(err));
        refresh();
      })
      .finally(() => setBusy(false));
  }
  const { revision } = task;
  const compare = op.proposed !== undefined || op.requested !== undefined;
  return (
    <section className={card + ' wrap-anywhere'}>
      <div className="space-y-1">
        <p className={note}>
          {say('外部作業', 'External action')} · {op.choice.connection}
        </p>
        <h2 className="text-lg font-semibold">
          {op.unresolved
            ? say(
                '反映不明のまま終了しました。再送していません',
                'Closed without confirmation. Nothing was resent.',
              )
            : task.state === 'canceled'
              ? say('依頼を取り消しました', 'Request canceled')
              : waiting && op.step === 'pending'
                ? say('反映の確認が必要です', 'Check the result of the write')
                : heading(op)}
        </h2>
        <p className={note}>{op.choice.effect}</p>
      </div>
      <p className="whitespace-pre-wrap">{task.input.request}</p>
      {op.previous && (
        <Button variant="outline" size="sm" onClick={() => select(op.previous!)}>
          {say('参照した依頼を開く', 'Open previous request')}
        </Button>
      )}
      {(op.before || compare) && (
        <div className="grid gap-3 @md:grid-cols-[1fr_auto_1fr] @md:items-center">
          <div className="min-w-0 rounded-lg border p-3">
            <p className={note}>{compare ? say('変更前', 'Before') : say('現在値', 'Current value')}</p>
            <p className="my-1 font-medium">
              {op.before?.value === '' ? say('（空欄）', '(blank)') : (op.before?.value ?? '—')}
            </p>
            {op.before && (
              <p className="text-xs text-muted-foreground">
                {say('版', 'Version')} {op.before.version}
              </p>
            )}
          </div>
          {compare && (
            <>
              <ArrowRight className="size-4 rotate-90 text-muted-foreground @md:rotate-0" aria-hidden />
              <div className="min-w-0 rounded-lg bg-muted/70 p-3">
                <p className={note}>
                  {op.after ? say('確認した値', 'Verified value') : say('変更案', 'Proposed value')}
                </p>
                <p className="my-1 font-medium">{op.after?.value ?? op.proposed ?? op.requested}</p>
                {op.after && (
                  <p className="text-xs text-muted-foreground">
                    {say('版', 'Version')} {op.after.version}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {task.state !== 'canceled' && <Notice op={op} />}
      {task.problem && !op.notice && (
        <p role="alert">
          {say(
            task.problem.message,
            'The operation stopped. Check its status on the service before trying again.',
          )}
        </p>
      )}
      {task.state === 'queued' && !op.attempt && (op.step === 'inspect' || op.step === 'prepare') && (
        <Button variant="outline" disabled={busy} onClick={() => decide({ revision, action: 'cancel' })}>
          {say('送信前に取り消す', 'Cancel before sending')}
        </Button>
      )}
      {waiting && op.step === 'pending' && op.attempt && (
        <details className="space-y-3">
          <summary className="cursor-pointer">
            {say('照合できないとき', 'If verification stays inconclusive')}
          </summary>
          <p className={note}>
            {say(
              '外部サービスで実際の状態を確認してください。次の時刻から、反映不明のまま他の操作の保留を解除できます。元の要求は再送しません。',
              'Check the external service first. After the time below, you may release the target without claiming success. The original request will never be resent.',
            )}
          </p>
          <p>{new Date(op.attempt.until + 600000).toLocaleString(say('ja-JP', 'en-GB'))}</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {say(
              '送信が止まり、外部の状態を確認した',
              'I verified that sending stopped and checked the external resource',
            )}
          </label>
          <Button
            disabled={busy || !checked}
            variant="outline"
            onClick={() => decide({ revision, action: 'abandon', attempt: op.attempt!.key, verified: true })}
          >
            {say('反映不明のまま終了', 'Close without confirmation')}
          </Button>
        </details>
      )}
      {waiting && op.step === 'question' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(new FormData(e.currentTarget).get('value') ?? '').trim();
            if (value) decide({ revision, action: 'replace', value });
          }}
        >
          <ValueField choice={op.choice} initial={op.proposed ?? op.requested} required />
          <Button disabled={busy} type="submit">
            {say('この値で更新する', 'Update with this value')}
          </Button>
        </form>
      )}
      {waiting && (
        <div className="flex flex-wrap gap-2">
          {op.step === 'pending' && (
            <Button disabled={busy} onClick={() => decide({ revision, action: 'reconcile' })}>
              {say('反映だけを確認', 'Check without resending')}
            </Button>
          )}
          {op.step === 'retry' && (
            <Button disabled={busy} onClick={() => decide({ revision, action: 'retry' })}>
              {say('読み直して再試行', 'Refresh and retry')}
            </Button>
          )}
          {(op.step === 'retry' || op.step === 'question') && (
            <Button variant="outline" disabled={busy} onClick={() => decide({ revision, action: 'cancel' })}>
              {say('依頼を取り消す', 'Cancel request')}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {read(error)}
        </p>
      )}
      {task.state === 'delivered' &&
        (follow ? (
          <OperationForm
            api={api}
            choice={op.choice}
            select={select}
            previous={task.id}
            onCancel={() => setFollow(false)}
          />
        ) : (
          <Button variant="outline" onClick={() => setFollow(true)}>
            {say('結果を参照して別の依頼を作る', 'Create a follow-up from this result')}
          </Button>
        ))}
    </section>
  );
}
