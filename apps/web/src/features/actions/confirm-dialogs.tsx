'use client';

import { useState } from 'react';
import { lookup } from '@/lib/lookup';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, sendFrom, useOpened } from './action-form';
import { publishNote } from './available';
import { ACTION_LABELS, LENSES, STAGES, short } from './labels';
import { Facts, NOTE_LIMIT, TextField } from './parts';
import { ReconsiderationNote, WithdrawalsNote } from './review-notes';

export function AcceptDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  const { task, revised } = opened;
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="accept"
      title={ACTION_LABELS.accept}
      send={() => sendFrom(session, opened, 'accept')}
    >
      <ReconsiderationNote detail={opened} />
      <WithdrawalsNote detail={opened} />
      {revised && <p>{revised.summary}</p>}
      <p>
        差分 <code>{short(task.candidate?.digest)}</code> を承認します。
        {task.github ? 'ドラフト PR の作成は承認後に選べます。' : '検証済みのパッチは承認後も保存できます。'}
      </p>
    </ActionForm>
  );
}

export function PublishDialog({ kind, session }: ActionDialogProps & { kind: 'publish' | 'reconcile' }) {
  const opened = useOpened(session);
  const { task } = opened;
  const withdrawn = opened.withdrawn?.length ?? 0;
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind={kind}
      title={ACTION_LABELS[kind]}
      send={() => sendFrom(session, opened, kind)}
    >
      <p>{publishNote(kind, task)}</p>
      {withdrawn > 0 && (
        <p>
          以前に直すと決めた問題を {withdrawn} 件撤回しています。この撤回の記録から PR
          の本文に載るのは件数だけです。総合判断の説明や実装担当のメモなどに書かれた内容は、伏せずに載ります。
        </p>
      )}
      <Facts
        rows={[
          ['対象', task.github],
          ['マージ先', task.branch],
          ['基準', short(task.base)],
          ['承認済みの差分', short(task.candidate?.digest)],
        ]}
      />
    </ActionForm>
  );
}

export function CancelDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="cancel"
      title={ACTION_LABELS.cancel}
      danger
      send={() => sendFrom(session, opened, 'cancel')}
    >
      <p>実行中の処理を終了します。取り消した依頼は再開できません。</p>
    </ActionForm>
  );
}

function retryScope({ task, decision }: Detail): string {
  const lens = task.stage === 'review' ? lookup(LENSES, decision.missing?.[0]) : undefined;
  if (lens) return `「${lens}」を再試行します。同じ差分で受け取ったほかの観点の判定は残ります。`;
  if (task.stage === 'observe')
    return '未着の観測を取り直します。補足を書くと、受領済みの観測も取り直す場合があります。';
  if (task.stage === 'decide')
    return 'この版の総合判断をやり直します。補足を書くと、観測から取り直す場合があります。';
  if (task.stage === 'choose')
    return '受付時に登録されていた候補から、作業環境をもう一度選びます。補足には、使う道具や版など、選ぶ手がかりになることを書いてください。';
  return `${lookup(STAGES, task.stage) ?? 'この工程'}から再試行します。`;
}

export function RetryDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  const [note, setNote] = useState('');
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="retry"
      title={ACTION_LABELS.retry}
      send={() => sendFrom(session, opened, 'retry', { note: note.trim() })}
    >
      <p>{retryScope(opened)}</p>
      <TextField
        label="追加の補足（任意）"
        value={note}
        onChange={setNote}
        limit={NOTE_LIMIT}
        hint="空欄でも、これまでの指示は引き継ぎます。補足は後の工程にも渡ります。"
      />
    </ActionForm>
  );
}
