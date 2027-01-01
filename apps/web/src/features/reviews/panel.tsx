'use client';
import { useState } from 'react';
import type { ReviewFinding, ReviewRound } from '@sacty/contracts/reviews';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { read, say } from '@/lib/locale';
import { type ReviewProps, useReviewAction } from './actions';
import { Repair } from './repair';
import { Risk } from './risk';

function stateOf(f: ReviewFinding) {
  if (f.omitted) return say('見送り', 'Skipped');
  return {
    open: say('未解消', 'Open'),
    fixed: say('修正済み', 'Fixed'),
    withdrawn: say('撤回', 'Withdrawn'),
    waiting: say('判断待ち', 'Pending'),
    duplicate: say('重複', 'Duplicate'),
    outside: say('対象外', 'Out of scope'),
    unsupported: say('根拠不足', 'Insufficient evidence'),
  }[f.state];
}
function Evidence({ item }: { item: ReviewFinding }) {
  return (
    <span className="block min-w-0 space-y-1.5">
      <span className="flex flex-wrap gap-2 text-xs">
        <strong>{stateOf(item)}</strong>
        {item.posted && say('投稿済み', 'Posted')}{' '}
        <code>
          {item.path} · L{item.line}
        </code>
      </span>
      <span className="block font-medium">{item.fact}</span>
      <span className="block">{item.impact}</span>
      <code className="block whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{item.quote}</code>
      <span className="block text-xs text-muted-foreground">{item.omitted ?? item.why}</span>
    </span>
  );
}
function historyStatus(round: ReviewRound) {
  switch (round.publication?.status) {
    case 'posted':
      return say('投稿済み', 'Posted');
    case 'superseded':
      return say('旧版に投稿', 'Posted to an older revision');
    case 'pending':
      return say('投稿の照合待ち', 'Check publication');
    case 'unresolved':
      return say('結果不明・再送停止', 'Unknown · resend stopped');
    case 'refused':
      return say('未反映', 'Not posted');
    default:
      return round.summary ? say('結果あり', 'Assessed') : say('未確定', 'Incomplete');
  }
}
function Assessment({ latest, ...props }: ReviewProps & { latest: ReviewRound }) {
  const {
    detail: { task, review_comments },
  } = props;
  const { busy, error, send } = useReviewAction(props);
  const rounds = task.external_review?.rounds ?? [];
  const [selected, change] = useState<string[]>([]);
  const [omitted, explain] = useState('');
  const pending = latest.publication?.status === 'pending';
  const live = !latest.stale && latest.open && task.state === 'delivered' && !pending;
  const choices = latest.findings.filter((f) => f.state === 'open' && !f.omitted);
  const visible = choices.filter((f) => selected.includes(f.id));
  const posting = visible.filter((f) => !f.posted).map((f) => f.id);
  const skipped = choices.some((f) => !f.posted && !selected.includes(f.id));
  const canPost =
    live &&
    (!latest.publication || latest.publication.status === 'refused') &&
    (posting.length > 0 ||
      (!latest.omissions.length &&
        !latest.findings.some((f) => f.posted || f.state === 'waiting' || f.state === 'unsupported') &&
        !choices.length));
  const other = latest.findings.filter((f) => !choices.includes(f));
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 text-sm wrap-anywhere">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">
            <a href={latest.url} rel="noreferrer" target="_blank" className="text-primary underline">
              {latest.github} #{latest.number}
            </a>{' '}
            · {historyStatus(latest)}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {latest.branch} ·{' '}
            <code>
              {latest.base.slice(0, 12)} → {latest.head.slice(0, 12)}
            </code>{' '}
            · CI {latest.ci}
          </p>
        </div>
        {pending ? (
          <Button size="sm" disabled={busy} onClick={() => void send('review-reconcile')}>
            {say('投稿結果を照合', 'Check publication')}
          </Button>
        ) : (
          ['blocked', 'canceled', 'delivered'].includes(task.state) && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void send('review-refresh')}>
              {say('更新を確認して再レビュー', 'Check updates and review again')}
            </Button>
          )
        )}
      </header>
      {pending && (
        <p role="status">
          {say(
            '投稿を再送せずに確認します。10分後の照合で投稿がなければ、もう一度選択できます。',
            'This checks without resending. If the post is still absent after ten minutes, you can make a new selection.',
          )}
        </p>
      )}
      {pending && (
        <details>
          <summary className="cursor-pointer">
            {say(
              'コメントの編集や削除で照合できない場合',
              'If edited or deleted comments prevent reconciliation',
            )}
          </summary>
          <p className="my-2 text-xs">
            {say(
              '投稿が存在する可能性があります。10分後から結果を未確認のまま記録し、選択した指摘は再送しないで次のレビューに進めます。',
              'A post may already exist. After ten minutes you can record the unknown result and continue without resending these findings.',
            )}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void send('review-stop')}>
            {say('再送せず照合を終了', 'Stop without resending')}
          </Button>
        </details>
      )}
      {latest.fork && (
        <p>
          {say(
            'fork のため差分だけを確認します。コードの実行と追記は行いません。',
            'This fork is reviewed from its diff only. No execution or push.',
          )}
        </p>
      )}
      {latest.stale && (
        <p role="alert">
          {say(
            'この結果は旧版のものです。最新の変更を確認してください。',
            'These results are outdated. Check for newer changes.',
          )}
        </p>
      )}
      <p className="whitespace-pre-wrap">
        {latest.summary ?? say('判断はまだ確定していません。', 'No final assessment yet.')}
      </p>
      {latest.risk && !latest.stale && <Risk risk={latest.risk} />}
      {latest.omissions.map((note) => (
        <p key={note} className="text-xs text-muted-foreground">
          {note}
        </p>
      ))}
      <details>
        <summary className="cursor-pointer">
          {say('観点と選択理由', 'Review areas and reasons')} · {latest.observations.length}
        </summary>
        <p className="py-2 text-xs">
          {say('目的・変更範囲・既存動作', 'Purpose, scope and existing behavior')}
        </p>
        {latest.observations.map((entry, index) => (
          <div key={index} className="space-y-1 border-t py-2">
            <p>{entry.summary}</p>
            {entry.perspectives.map((p) => (
              <p key={p.name} className="text-xs">
                {p.name} · {p.reason}
              </p>
            ))}
          </div>
        ))}
      </details>
      {!!review_comments?.length && (
        <details>
          <summary className="cursor-pointer">
            {say('コメント・返信', 'Comments and replies')} · {review_comments.length}
          </summary>
          {review_comments.map((comment) => (
            <div key={comment.id} className="space-y-1 border-t py-2">
              <p className="text-xs text-muted-foreground">
                {comment.author} · {comment.path} {comment.line} {comment.reply_to && '↳ ' + comment.reply_to}
              </p>
              <p className="whitespace-pre-wrap">{comment.body}</p>
            </div>
          ))}
        </details>
      )}
      {choices.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="font-semibold">
            {say('指摘を選ぶ', 'Select findings')} · {selected.length}/{choices.length}
          </legend>
          {choices.map((item) => (
            <label className="flex items-start gap-3 rounded-lg border p-3" key={item.id}>
              <input
                aria-label={item.fact}
                disabled={!live || busy}
                className="mt-1 accent-primary"
                type="checkbox"
                checked={selected.includes(item.id)}
                onChange={(e) =>
                  change(e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
                }
              />
              <Evidence item={item} />
            </label>
          ))}
        </fieldset>
      )}
      {other.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            {say('修正済み・保留・見送り', 'Fixed, pending and skipped')} · {other.length}
          </summary>
          {other.map((item) => (
            <div key={item.id} className="border-t py-2">
              <Evidence item={item} />
            </div>
          ))}
        </details>
      )}
      {canPost && skipped && (
        <label className="block space-y-1">
          {say('今回投稿しない指摘の見送り理由', 'Why skip the unselected findings?')}
          <Textarea maxLength={500} value={omitted} onChange={(e) => explain(e.target.value)} disabled={busy} />
        </label>
      )}
      {live && (
        <div className="space-y-2">
          {canPost && (
            <p className="text-xs text-muted-foreground">
              {say(
                '要約とリスク、選択した未投稿の行コメントを 1 件のレビューとして投稿します。承認や変更要求は送りません。',
                'Post a summary, risk and the selected new line comments as one review. This sends no approval or change request.',
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canPost && (
              <Button
                disabled={busy || (skipped && !omitted.trim())}
                onClick={() =>
                  void send('review-post', { selected: posting, omitted: skipped ? omitted.trim() : undefined })
                }
              >
                {say('GitHub に投稿', 'Post to GitHub')} · {posting.length}
              </Button>
            )}
            {!latest.fork && choices.length > 0 && (
              <Button
                variant="outline"
                disabled={busy || !visible.length}
                onClick={() => void send('review-repair', { selected })}
              >
                {latest.writable
                  ? say('選択した指摘の修正を依頼', 'Request selected fixes')
                  : say('修正パッチを依頼', 'Request a patch')}
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {read(error)}
        </p>
      )}
      {rounds.length > 1 && (
        <details>
          <summary className="cursor-pointer">
            {say('以前のレビュー', 'Earlier reviews')} · {rounds.length - 1}
          </summary>
          {rounds
            .slice(0, -1)
            .reverse()
            .map((round, index) => (
              <details key={index} className="border-t py-2">
                <summary className="cursor-pointer">
                  {round.head.slice(0, 12)} · {historyStatus(round)}
                </summary>
                <p>{round.summary}</p>
                {round.findings.map((f) => (
                  <div key={f.id} className="py-2">
                    <Evidence item={f} />
                  </div>
                ))}
              </details>
            ))}
        </details>
      )}
    </section>
  );
}

export function ReviewPanel(props: ReviewProps) {
  const { task } = props.detail;
  const round = task.external_review?.rounds.at(-1);
  const risk = props.detail.current_risk;
  return (
    <>
      {risk && <Risk risk={risk} />}
      {task.repair_pull && <Repair link={task.repair_pull} {...props} />}
      {round && <Assessment latest={round} {...props} />}
    </>
  );
}
