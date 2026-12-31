'use client';

import { useState } from 'react';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { approvesOnPull, previousMerged, revisesMerged, updatesPull } from '@/lib/publication';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, sendFrom, useOpened } from './action-form';
import { actionLabel, publishNote, versionName } from './available';
import { DiscardKept, type KeptForm, KeptInput, KeptNotice, sendTextFrom, writeText } from './kept-input';
import { ACTION_LABELS, amount, LENSES, STAGES, short } from './labels';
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
          {say(
            `以前に直すと決めた問題を ${withdrawn} 件撤回しています。この撤回の記録から PR の本文に載るのは件数だけです。総合判断の説明や実装担当のメモなどに書かれた内容は、伏せずに載ります。`,
            `Withdrawn after being marked for fixing: ${amount(withdrawn, 'issue')}. From these withdrawal records, only the count appears in the PR description. Anything written elsewhere, such as in the overall decision or the implementer’s notes, is included without being hidden.`,
          )}
        </p>
      )}
      <Facts
        rows={[
          [say('対象', 'Repository'), task.github],
          [
            revisesMerged(task) ? say('照合する PR', 'PR to compare') : say('更新する PR', 'PR to update'),
            updatesPull(task) ? task.published_url : undefined,
          ],
          [say('マージ先', 'Merge into'), task.branch],
          [say('基準', 'Base'), short(task.base)],
          [
            say(versionName(task), approvesOnPull(task) ? 'Verified changes' : 'Approved changes'),
            short(task.candidate?.digest),
          ],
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
      <p>
        {say(
          '実行中の処理を終了します。取り消した依頼は再開できません。',
          'This ends any work in progress. A canceled task cannot be resumed.',
        )}
      </p>
      {updatesPull(opened.task) && (
        <p>
          {revisesMerged(opened.task)
            ? say(
                '前に発行した版の PR はマージ済みです。途中の修正は含まれていません。',
                'The PR for the previously issued version has been merged. The unfinished revision is not included.',
              )
            : say(
                '前に発行した PR は閉じずに残ります。不要なら GitHub で閉じてください。',
                'The previously issued PR stays open. If you do not need it, close it on GitHub.',
              )}
        </p>
      )}
      {previousMerged(opened.task) && (
        <p>
          {say(
            `今回の修正版は、マージ済みの PR に含まれていません。取り消すと「${ACTION_LABELS.download}」を使えなくなるので、必要なら先に保存してください。`,
            `This revision is not included in the merged PR. After you cancel, “${ACTION_LABELS.download}” is no longer available, so save it first if you need it.`,
          )}
        </p>
      )}
    </ActionForm>
  );
}

function retryScope({ task, decision }: Detail): string {
  const lens = task.stage === 'review' ? lookup(LENSES, decision.missing?.[0]) : undefined;
  if (lens)
    return say(
      `「${lens}」を再試行します。同じ差分で受け取ったほかの観点の判定は残ります。`,
      `This retries “${lens}”. Decisions already received for other review areas of the same changes are kept.`,
    );
  if (task.stage === 'observe')
    return say(
      '未着の観測を取り直します。補足を書くと、受領済みの観測も取り直す場合があります。',
      'This collects the missing observations again. If you add a note, observations already received may also be collected again.',
    );
  if (task.stage === 'decide')
    return say(
      'この版の総合判断をやり直します。補足を書くと、観測から取り直す場合があります。',
      'This makes the overall decision for this version again. If you add a note, it may start again from the observations.',
    );
  if (task.stage === 'choose')
    return say(
      '受付時に登録されていた候補から、作業環境をもう一度選びます。補足には、使う道具や版など、選ぶ手がかりになることを書いてください。',
      'This chooses the environment again from the candidates registered when the task was accepted. In the note, write anything that helps with the choice, such as the tools and versions to use.',
    );
  const stage = lookup(STAGES, task.stage);
  return say(
    `${stage ?? 'この工程'}から再試行します。`,
    stage ? `This retries from the “${stage}” step.` : 'This retries from the current step.',
  );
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
        label={say('追加の補足（任意）', 'Additional note (optional)')}
        value={note}
        onChange={(value) => {
          setNote(value);
          writeText(session, opened, 'retry', { note: value, question: '' });
        }}
        limit={NOTE_LIMIT}
        hint={say(
          '空欄でも、これまでの指示は引き継ぎます。補足は後の工程にも渡ります。',
          'Earlier instructions are carried over even if you leave this blank. Your note is also passed to later steps.',
        )}
        autoFocus={resumed}
      />
      <DiscardKept kept={kept} onDiscard={onDiscard} />
    </ActionForm>
  );
}
