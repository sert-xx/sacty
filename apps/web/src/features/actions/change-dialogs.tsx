'use client';

import { useId, useState } from 'react';
import { Label } from '@/components/ui/label';
import { type ActionDialogProps, ActionForm, useOpened } from './action-form';
import { canRequestWithAmend, redirectModes, redirectNote } from './available';
import {
  type Composed,
  DiscardKept,
  type KeptForm,
  KeptInput,
  KeptNotice,
  sendTextFrom,
  writeText,
} from './kept-input';
import { ACTION_LABELS, INTENTS } from './labels';
import { Hint, NOTE_LIMIT, Quote, selectClass, TextField } from './parts';
import { type AmendRequest, InputError } from './request';
import { ChangedExamples } from './review-notes';
import { picksAt } from './unsent';

const AMEND_REQUESTS: Record<AmendRequest, string> = {
  review: '今の差分を再評価する',
  needed: '再評価し、必要な場合だけ実装を依頼する',
  now: '先に実装を依頼してから評価する',
};

export function AmendDialog({ session }: ActionDialogProps) {
  return (
    <KeptInput kind="amend" session={session}>
      {(form) => <AmendForm session={session} {...form} />}
    </KeptInput>
  );
}

export function AmendForm({ session, kept, resumed, onDiscard }: ActionDialogProps & KeptForm) {
  const opened = useOpened(session);
  const { task } = opened;
  const criteria = opened.criteria ?? [];
  const id = useId();
  // 条件を足しても未実施の作業は残るため、サーバーは差し替えだけを受け付ける。
  const replaceOnly = task.unmet !== undefined;
  const canRequest = canRequestWithAmend(task);
  const [values, setValues] = useState(() => {
    const picks = picksAt(kept, task.revision);
    const implement: AmendRequest = picks.implement ?? 'review';
    return { criterion: kept?.note ?? '', replace: picks.replace ?? (replaceOnly ? 1 : 0), implement };
  });
  const { criterion, replace, implement } = values;
  const former = criteria[replace - 1];
  const compose = (next: typeof values): Composed => {
    const target = criteria[next.replace - 1];
    const method = target ? `条件 ${next.replace}「${target}」を差し替え` : '条件を追加';
    return {
      note: next.criterion,
      question: canRequest ? `${method}\n${AMEND_REQUESTS[next.implement]}` : method,
      picks: { replace: next.replace, implement: next.implement },
    };
  };
  const change = (patch: Partial<typeof values>) => {
    const next = { ...values, ...patch };
    setValues(next);
    writeText(session, opened, 'amend', compose(next));
  };
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="amend"
      title="受け入れ条件を変更"
      submitLabel="変更して再開"
      keepsInput
      send={async () => {
        const value = criterion.trim();
        if (!value) throw new InputError('新しい条件を入力してください。');
        return sendTextFrom(session, opened, 'amend', compose(values), {
          criterion: value,
          replace,
          implement: canRequest ? implement : undefined,
        });
      }}
    >
      <KeptNotice kind="amend" kept={kept} revision={task.revision} />
      <ChangedExamples comparisons={opened.comparisons ?? []} />
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-replace`}>変更方法</Label>
        <select
          id={`${id}-replace`}
          className={selectClass}
          value={replace}
          onChange={(event) => change({ replace: Number(event.target.value) })}
        >
          {!replaceOnly && <option value={0}>条件を追加</option>}
          {criteria.map((value, index) => (
            <option key={value} value={index + 1}>
              条件 {index + 1} を差し替え · {[...value].slice(0, 24).join('')}
            </option>
          ))}
        </select>
        {replaceOnly && (
          <Hint>
            条件を足しても未実施の作業は残るため、差し替えだけを選べます。途中の成果を引き継ぐには「
            {ACTION_LABELS.answer}」を使ってください。
          </Hint>
        )}
      </div>
      {former && <Quote label="変更前">{former}</Quote>}
      <TextField
        label="新しい条件"
        value={criterion}
        onChange={(value) => change({ criterion: value })}
        required
        placeholder="どんなときに、どうなればよいか"
        hint="1 件につき 140 文字まで"
        autoFocus={resumed}
      />
      <DiscardKept kept={kept} onDiscard={onDiscard} />
      <p>
        {task.state === 'approved' && '今の承認は取り消されます。'}
        {canRequest
          ? `新しい条件で差分を評価します。自動修正の残りは ${task.max_reworks - task.reworks} 回です。`
          : '新しい条件で作業を再開します。'}
        変更範囲と検証コマンドは変わりません。
      </p>
      {canRequest && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-implement`}>訂正後の進め方</Label>
          <select
            id={`${id}-implement`}
            className={selectClass}
            value={implement}
            onChange={(event) => change({ implement: event.target.value as AmendRequest })}
          >
            {Object.entries(AMEND_REQUESTS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <Hint>実装の依頼は自動修正とは別に 1 回です。</Hint>
        </div>
      )}
    </ActionForm>
  );
}

export function RedirectDialog({ session }: ActionDialogProps) {
  return (
    <KeptInput kind="redirect" session={session}>
      {(form) => <RedirectForm session={session} {...form} />}
    </KeptInput>
  );
}

export function RedirectForm({ session, kept, resumed, onDiscard }: ActionDialogProps & KeptForm) {
  const opened = useOpened(session);
  const { modes, initial } = redirectModes(opened.task);
  const id = useId();
  const [values, setValues] = useState(() => {
    const picked = picksAt(kept, opened.task.revision).mode;
    return { mode: modes.find((value) => value === picked) ?? initial, note: kept?.note ?? '' };
  });
  const { mode, note } = values;
  const compose = (next: typeof values): Composed => ({
    note: next.note,
    question: INTENTS[next.mode],
    picks: { mode: next.mode },
  });
  const change = (patch: Partial<typeof values>) => {
    const next = { ...values, ...patch };
    setValues(next);
    writeText(session, opened, 'redirect', compose(next));
  };
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="redirect"
      title={ACTION_LABELS.redirect}
      submitLabel="訂正してやり直す"
      keepsInput={Boolean(note.trim())}
      send={() => sendTextFrom(session, opened, 'redirect', compose(values), { mode, note: note.trim() })}
    >
      <KeptNotice kind="redirect" kept={kept} revision={opened.task.revision} />
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-mode`}>受け取りたい成果</Label>
        <select
          id={`${id}-mode`}
          className={selectClass}
          value={mode}
          onChange={(event) => {
            const next = modes.find((value) => value === event.target.value);
            if (next) change({ mode: next });
          }}
        >
          {modes.map((value) => (
            <option key={value} value={value}>
              {INTENTS[value]}
            </option>
          ))}
        </select>
      </div>
      <TextField
        label="訂正・補足"
        value={note}
        onChange={(value) => change({ note: value })}
        rows={4}
        limit={NOTE_LIMIT}
        placeholder="前提の訂正や、変更してほしい点"
        autoFocus={resumed}
      />
      <DiscardKept kept={kept} onDiscard={onDiscard} />
      <Hint>{redirectNote(opened.task)}</Hint>
    </ActionForm>
  );
}
