import { useState } from 'react';
import type { RepairLink } from '@sacty/contracts/reviews';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { read, say, text, type Text } from '@/lib/locale';
import { type ReviewProps, useReviewAction } from './actions';

export function Repair({ link, ...props }: ReviewProps & { link: RepairLink }) {
  const {
    detail: { task },
    api,
    select,
  } = props;
  const { busy, error, send } = useReviewAction(props);
  const [patch, setPatch] = useState('');
  const [failed, setFailure] = useState<Text | string>();
  const [reading, setReading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const digest = task.candidate?.digest;
  const pending = !!link.confirmed;
  async function readPatch() {
    if (!digest) return;
    setReading(true);
    setFailure(undefined);
    try {
      setPatch(
        await api.text(
          '/api/tasks/' + encodeURIComponent(task.id) + '/diff?digest=' + encodeURIComponent(digest),
        ),
      );
    } catch (e) {
      setFailure(
        e instanceof ApiError ? e.text : text('差分を読み込めません。', 'Could not read the changes.'),
      );
    } finally {
      setReading(false);
    }
  }
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm wrap-anywhere">
      <h2 className="font-semibold">
        {say('引き継ぎ修正', 'Repair on the existing PR')} ·{' '}
        <a href={link.url} target="_blank" rel="noreferrer" className="text-primary underline">
          {link.github} #{link.number}
        </a>
      </h2>
      <p>
        <code>
          {link.ref} · {link.head.slice(0, 12)}
        </code>
      </p>
      <p>
        {link.rejected
          ? say(
              'パッチに切り替えました。すでに届いたコミットは取り消しません。適用する前に元の PR を確認してください。',
              'Switched to a patch. Existing commits remain in place. Check the original PR before applying it.',
            )
          : link.resolution === 'fixed'
            ? say(
                '選択した指摘の解消を確認しました。マージは作者が判断します。',
                'Selected findings verified as fixed. The author decides when to merge.',
              )
            : link.applied
              ? say(
                  '追記済みです。元のレビューで解消状況を確認してください。',
                  'Commit found. Check the original review for unresolved findings.',
                )
              : !link.writable
                ? say(
                    '追記は行いません。検証済みのパッチを受け取れます。',
                    'No push will be made. Collect the patch after verification.',
                  )
                : pending
                  ? say(
                      '追記結果の確認中です。照合しても再送しません。',
                      'The result is unknown. Reconciliation does not push again.',
                    )
                  : say(
                      '確認後に、この PR の作業ブランチへコミットを 1 件追加します。別の PR は作成しません。',
                      'Confirm to append one commit to this working branch. No new PR will be created.',
                    )}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={() => select(link.review)}>
        {say('元のレビューを開く', 'Open the review')}
      </Button>
      {link.writable && digest && task.state === 'ready' && (
        <>
          {!pending && !patch && (
            <Button
              type="button"
              variant="outline"
              className="ml-2"
              disabled={reading}
              onClick={() => void readPatch()}
            >
              {say('追記する差分を確認', 'Inspect the proposed commit')}
            </Button>
          )}
          {!pending && patch && (
            <>
              <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{patch}</pre>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                {say(
                  'この差分を確認し、上記の作業ブランチへの追記を許可します。',
                  'I reviewed the changes and authorize a commit to this branch.',
                )}
              </label>
            </>
          )}
          {(pending || patch) && (
            <Button
              type="button"
              disabled={busy || (!pending && !confirmed)}
              onClick={() => void send('repair-append', { digest })}
            >
              {pending ? say('反映を照合', 'Check for the commit') : say('同じ PR に追記', 'Commit to this PR')}
            </Button>
          )}
          <details className="space-y-1">
            <summary className="cursor-pointer">{say('追記をやめる場合', 'Stop appending')}</summary>
            <p className="text-xs">
              {say(
                'これ以上追記しません。すでに届いた変更は取り消さないため、パッチを使う前に PR の履歴を確認してください。',
                'Stop further writes. A commit may already be present. Check the PR before applying the patch.',
              )}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void send('repair-patch', { digest })}
            >
              {say('パッチに切り替える', 'Switch to patch delivery')}
            </Button>
          </details>
        </>
      )}
      {(error || failed) && (
        <p className="text-destructive" role="alert">
          {read(error ?? failed ?? '')}
        </p>
      )}
    </section>
  );
}
