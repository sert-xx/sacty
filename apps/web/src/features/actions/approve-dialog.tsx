'use client';

import { useState } from 'react';
import { say } from '@/lib/locale';
import { approvesOnPull } from '@/lib/publication';
import type { Brief, Task } from '@/lib/types';
import { type ActionDialogProps, ActionForm, useOpened } from './action-form';
import { isManaged, questionFor } from './available';
import { BRIEF_LIMIT, type BriefDraft, briefLength, draftOf, editedBrief } from './brief';
import { DiscardKept, type KeptForm, KeptInput, KeptNotice, sendTextFrom, writeText } from './kept-input';
import { ACTION_LABELS } from './labels';
import { Hint, NOTE_LIMIT, TextField } from './parts';
import { InputError, NOTE_MISSING } from './request';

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
      submitLabel={edited ? say('編集して承認', 'Approve with edits') : ACTION_LABELS.approve}
      keepsInput={Boolean(note.trim())}
      send={async () => {
        if (question && !note.trim()) throw new InputError(NOTE_MISSING);
        const fields = { note: note.trim(), brief: edited };
        return sendTextFrom(session, opened, 'approve', { note, question }, fields);
      }}
    >
      <KeptNotice kind="approve" kept={kept} revision={task.revision} />
      <p>{say('この提案を確定し、実装を開始します。', 'This finalizes the plan and starts implementation.')}</p>
      {approvesOnPull(task) && (
        <p>
          {say(
            `ここで承認するのは提案だけです。できた差分は ${task.github ?? ''} のドラフト PR で確認します。`,
            `You are approving only the plan here. You review the resulting changes in a draft PR on ${task.github ?? 'GitHub'}.`,
          )}
        </p>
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
      {edited && (
        <Hint>
          {say(
            '提案の編集は、閉じると消えます。必要な文章は、閉じる前に写してください。',
            'Edits to the plan are lost when you close this dialog. Copy any text you need before closing.',
          )}
        </Hint>
      )}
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
      <summary className="cursor-pointer text-sm font-medium">
        {say('承認前に内容を編集', 'Edit before approving')}
      </summary>
      <div className="mt-3 grid gap-4">
        <Hint>
          {say(
            '再提案を挟まず、編集した内容で実装を始めます。箇条書きの項目は 1 行に 1 件、各 140 文字までです。',
            'Implementation starts with your edits, without another plan. For lists, write one item per line, up to 140 characters each.',
          )}
        </Hint>
        <TextField
          label={say('目的（1 文・160 文字まで）', 'Goal (one sentence, up to 160 characters)')}
          rows={2}
          {...field('goal')}
        />
        <TextField
          label={say('受け入れ条件（1〜5 件）', 'Acceptance criteria (1 to 5)')}
          rows={4}
          hint={
            task.input.criteria?.length
              ? say(
                  '依頼時に指定した条件はそのまま残してください。',
                  'Keep the criteria specified in the original request as they are.',
                )
              : undefined
          }
          {...field('criteria')}
        />
        <TextField
          label={say('変更方針（1〜3 件）', 'Approach (1 to 3 items)')}
          rows={3}
          {...field('approach')}
        />
        {isManaged(task) && (
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="accent-primary"
                checked={draft.parallel}
                onChange={(event) => onChange({ ...draft, parallel: event.target.checked })}
              />
              {say('独立した方針ごとに分担する', 'Split the work by independent approach item')}
            </label>
            <Hint>
              {say(
                '2〜3 件の作業を同じ基準版から開始します。共有箇所を変更するときは一括で進めてください。',
                'Starts 2 or 3 pieces of work from the same base version. If they change shared code, do them together instead.',
              )}
            </Hint>
          </div>
        )}
        <TextField
          label={say('対象外（任意・3 件まで）', 'Out of scope (optional, up to 3 items)')}
          rows={2}
          {...field('excludes')}
        />
        <p className={length > BRIEF_LIMIT ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {say(
            `確認事項を含む合計　${length} / ${BRIEF_LIMIT} 文字`,
            `Total including the question: ${length} / ${BRIEF_LIMIT} characters`,
          )}
        </p>
      </div>
    </details>
  );
}
