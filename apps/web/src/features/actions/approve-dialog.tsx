'use client';

import { useState } from 'react';
import { approvesOnPull } from '@/lib/publication';
import type { Brief, Task } from '@/lib/types';
import { type ActionDialogProps, ActionForm, useOpened } from './action-form';
import { isManaged, questionFor } from './available';
import { BRIEF_LIMIT, type BriefDraft, briefLength, draftOf, editedBrief } from './brief';
import { DiscardKept, type KeptForm, KeptInput, KeptNotice, sendTextFrom, writeText } from './kept-input';
import { ACTION_LABELS } from './labels';
import { Hint, NOTE_LIMIT, TextField } from './parts';
import { InputError } from './request';

export function ApproveDialog({ session }: ActionDialogProps) {
  return (
    <KeptInput kind="approve" session={session}>
      {(form) => <ApproveForm session={session} {...form} />}
    </KeptInput>
  );
}

// 残すのは質問への回答だけ。提案の編集は、その提案の本文に対するものなので、開き直した提案には当てはめない。
function ApproveForm({ session, kept, resumed, onDiscard }: ActionDialogProps & KeptForm) {
  const opened = useOpened(session);
  const { task } = opened;
  const original = task.brief;
  const question = questionFor('approve', opened);
  const [note, setNote] = useState(question ? (kept?.note ?? '') : '');
  const [draft, setDraft] = useState(() => original && draftOf(original));
  const edited = original && draft && editedBrief(draft, original);
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="approve"
      title={ACTION_LABELS.approve}
      submitLabel={edited ? '編集して承認' : ACTION_LABELS.approve}
      keepsInput={Boolean(note.trim())}
      send={async () => {
        if (question && !note.trim()) throw new InputError('内容を入力してください。');
        const fields = { note: note.trim(), brief: edited };
        return sendTextFrom(session, opened, 'approve', { note, question }, fields);
      }}
    >
      <KeptNotice kind="approve" kept={kept} revision={task.revision} />
      <p>この提案を確定し、実装を開始します。</p>
      {approvesOnPull(task) && (
        <p>ここで承認するのは提案だけです。できた差分は {task.github} のドラフト PR で確認します。</p>
      )}
      {question && (
        <TextField
          label={question}
          value={note}
          onChange={(value) => {
            setNote(value);
            writeText(session, opened, 'approve', { note: value, question });
          }}
          rows={4}
          limit={NOTE_LIMIT}
          required
          autoFocus={resumed}
        />
      )}
      <DiscardKept kept={kept} onDiscard={onDiscard} />
      {original && draft && (
        <BriefEditor task={task} draft={draft} length={briefLength(edited ?? original)} onChange={setDraft} />
      )}
      {edited && <Hint>提案の編集は、閉じると消えます。必要な文章は、閉じる前に写してください。</Hint>}
    </ActionForm>
  );
}

function BriefEditor({
  task,
  draft,
  length,
  onChange,
}: {
  task: Task;
  draft: BriefDraft;
  length: number;
  onChange: (draft: BriefDraft) => void;
}) {
  const field = (key: Exclude<keyof Brief & keyof BriefDraft, 'parallel'>) => ({
    value: draft[key],
    onChange: (value: string) => onChange({ ...draft, [key]: value }),
  });
  return (
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer text-sm font-medium">承認前に内容を編集</summary>
      <div className="mt-3 grid gap-4">
        <Hint>
          再提案を挟まず、編集した内容で実装を始めます。箇条書きの項目は 1 行に 1 件、各 140 文字までです。
        </Hint>
        <TextField label="目的（1 文・160 文字まで）" rows={2} {...field('goal')} />
        <TextField
          label="受け入れ条件（1〜5 件）"
          rows={4}
          hint={task.input.criteria?.length ? '依頼時に指定した条件はそのまま残してください。' : undefined}
          {...field('criteria')}
        />
        <TextField label="変更方針（1〜3 件）" rows={3} {...field('approach')} />
        {isManaged(task) && (
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="accent-primary"
                checked={draft.parallel}
                onChange={(event) => onChange({ ...draft, parallel: event.target.checked })}
              />
              独立した方針ごとに分担する
            </label>
            <Hint>2〜3 件の作業を同じ基準版から開始します。共有箇所を変更するときは一括で進めてください。</Hint>
          </div>
        )}
        <TextField label="対象外（任意・3 件まで）" rows={2} {...field('excludes')} />
        <p className={length > BRIEF_LIMIT ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          確認事項を含む合計　{length} / {BRIEF_LIMIT} 文字
        </p>
      </div>
    </details>
  );
}
