'use client';

import { useId, useState } from 'react';
import { Label } from '@/components/ui/label';
import { type ActionDialogProps, ActionForm, sendFrom, useOpened } from './action-form';
import { canRequestWithAmend, redirectModes } from './available';
import { ACTION_LABELS, INTENTS } from './labels';
import { Hint, NOTE_LIMIT, Quote, selectClass, TextField } from './parts';
import { type AmendRequest, InputError } from './request';
import { ChangedExamples } from './review-notes';

const AMEND_REQUESTS: Record<AmendRequest, string> = {
  review: '今の差分を再評価する',
  needed: '再評価し、必要な場合だけ実装を依頼する',
  now: '先に実装を依頼してから評価する',
};

export function AmendDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  const { task } = opened;
  const criteria = opened.criteria ?? [];
  const id = useId();
  // 条件を足しても未実施の作業は残るため、サーバーは差し替えだけを受け付ける。
  const replaceOnly = task.unmet !== undefined;
  const [replace, setReplace] = useState(replaceOnly ? 1 : 0);
  const [criterion, setCriterion] = useState('');
  const [implement, setImplement] = useState<AmendRequest>('review');
  const canRequest = canRequestWithAmend(task);
  const former = criteria[replace - 1];
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="amend"
      title="受け入れ条件を変更"
      submitLabel="変更して再開"
      send={async () => {
        const value = criterion.trim();
        if (!value) throw new InputError('新しい条件を入力してください。');
        return sendFrom(session, opened, 'amend', {
          criterion: value,
          replace,
          implement: canRequest ? implement : undefined,
        });
      }}
    >
      <ChangedExamples comparisons={opened.comparisons ?? []} />
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-replace`}>変更方法</Label>
        <select
          id={`${id}-replace`}
          className={selectClass}
          value={replace}
          onChange={(event) => setReplace(Number(event.target.value))}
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
        onChange={setCriterion}
        required
        placeholder="どんなときに、どうなればよいか"
        hint="1 件につき 140 文字まで"
      />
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
            onChange={(event) => setImplement(event.target.value as AmendRequest)}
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
  const opened = useOpened(session);
  const { modes, initial } = redirectModes(opened.task);
  const id = useId();
  const [mode, setMode] = useState(initial);
  const [note, setNote] = useState('');
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="redirect"
      title={ACTION_LABELS.redirect}
      submitLabel="訂正してやり直す"
      send={() => sendFrom(session, opened, 'redirect', { mode, note: note.trim() })}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-mode`}>受け取りたい成果</Label>
        <select
          id={`${id}-mode`}
          className={selectClass}
          value={mode}
          onChange={(event) => {
            const next = modes.find((value) => value === event.target.value);
            if (next) setMode(next);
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
        onChange={setNote}
        rows={4}
        limit={NOTE_LIMIT}
        placeholder="前提の訂正や、変更してほしい点"
      />
      <Hint>
        元の依頼と今回の補足を使ってやり直します。以前の成果は保存され、他の依頼の参照版は変わりません。開発は提案の承認後に始まります。
      </Hint>
    </ActionForm>
  );
}
