'use client';

import { useState } from 'react';
import { lookup } from '@/lib/lookup';
import { previousMerged, revisesMerged, updatesPull } from '@/lib/publication';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, sendFrom, useOpened } from './action-form';
import { actionLabel, publishNote, versionName } from './available';
import { DiscardKept, type KeptForm, KeptInput, KeptNotice, sendTextFrom, writeText } from './kept-input';
import { ACTION_LABELS, LENSES, STAGES, short } from './labels';
import { Facts, NOTE_LIMIT, TextField } from './parts';

export function PublishDialog({ kind, session }: ActionDialogProps & { kind: 'publish' | 'reconcile' }) {
  const opened = useOpened(session);
  const { task } = opened;
  const withdrawn = opened.withdrawn?.length ?? 0;
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind={kind}
      title={actionLabel(kind, task)}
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
          [
            revisesMerged(task) ? '照合する PR' : '更新する PR',
            updatesPull(task) ? task.published_url : undefined,
          ],
          ['マージ先', task.branch],
          ['基準', short(task.base)],
          [versionName(task), short(task.candidate?.digest)],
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
      {updatesPull(opened.task) && (
        <p>
          {revisesMerged(opened.task)
            ? '前に発行した版の PR はマージ済みです。途中の修正は含まれていません。'
            : '前に発行した PR は閉じずに残ります。不要なら GitHub で閉じてください。'}
        </p>
      )}
      {previousMerged(opened.task) && (
        <p>{`今回の修正版は、マージ済みの PR に含まれていません。取り消すと「${ACTION_LABELS.download}」を使えなくなるので、必要なら先に保存してください。`}</p>
      )}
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
  return (
    <KeptInput kind="retry" session={session}>
      {(form) => <RetryForm session={session} {...form} />}
    </KeptInput>
  );
}

function RetryForm({ session, kept, resumed, onDiscard }: ActionDialogProps & KeptForm) {
  const opened = useOpened(session);
  const [note, setNote] = useState(kept?.note ?? '');
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="retry"
      title={ACTION_LABELS.retry}
      keepsInput={Boolean(note.trim())}
      send={() => sendTextFrom(session, opened, 'retry', { note, question: '' }, { note: note.trim() })}
    >
      <KeptNotice kind="retry" kept={kept} revision={opened.task.revision} />
      <p>{retryScope(opened)}</p>
      <TextField
        label="追加の補足（任意）"
        value={note}
        onChange={(value) => {
          setNote(value);
          writeText(session, opened, 'retry', { note: value, question: '' });
        }}
        limit={NOTE_LIMIT}
        hint="空欄でも、これまでの指示は引き継ぎます。補足は後の工程にも渡ります。"
        autoFocus={resumed}
      />
      <DiscardKept kept={kept} onDiscard={onDiscard} />
    </ActionForm>
  );
}
