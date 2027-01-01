'use client';
import { useEffect, useId, useRef, useState } from 'react';
import type { OperationChoice, OperationRequest } from '@sacty/contracts/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { say, read, type Text } from '@/lib/locale';
import type { Api } from '@/lib/api';
import type { NewTaskProps } from '../create';
import { Field } from '../create/fields';
import { card, note, PickOne, Dismiss, failure } from '../automation/shared';

export function StartOperation({ api, onCreated, onCancel }: NewTaskProps) {
  const [choices, setChoices] = useState<OperationChoice[]>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState<Text | string>();
  useEffect(() => {
    const controller = new AbortController();
    void api
      .get<OperationChoice[]>('/api/operations', { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setChoices(items);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(failure(err));
      });
    return () => controller.abort();
  }, [api]);
  const choice = choices?.find((c) => c.connection === selected);
  return (
    <div className={card}>
      <h2 className="text-lg font-semibold">
        {say('登録先での単発作業', 'One action on a registered target')}
      </h2>
      <p className={note}>
        {say(
          '対象を選んで、読み取り、変更案の作成、更新のいずれかを依頼します。',
          'Choose a target to read, draft a change or update.',
        )}
      </p>
      {error ? (
        <p role="alert">{read(error)}</p>
      ) : !choices ? (
        <p role="status">{say('読み込み中…', 'Loading…')}</p>
      ) : !choices.length ? (
        <p>
          {say(
            '利用できる操作がありません。運用設定の operations を確認してください。',
            'No actions are available. Check operations in the operator settings.',
          )}
        </p>
      ) : (
        <PickOne label={say('接続と対象', 'Connection and target')} value={selected} onChange={setSelected}>
          <option value="">{say('対象を選択', 'Choose a target')}</option>
          {choices.map((c) => (
            <option key={c.connection} value={c.connection}>
              {c.project} · {c.label} ({c.connection})
            </option>
          ))}
        </PickOne>
      )}
      {choice ? (
        <OperationForm key={choice.binding} api={api} choice={choice} select={onCreated} onCancel={onCancel} />
      ) : (
        <Dismiss onCancel={onCancel} />
      )}
    </div>
  );
}

export function ValueField({
  choice,
  initial,
  required = false,
}: {
  choice: OperationChoice;
  initial?: string;
  required?: boolean;
}) {
  const id = useId();
  const label = say('変更後の値', 'New value');
  const hint = required
    ? say('この値で更新します。', 'This value will be written.')
    : say(
        '値を指定すると、そのまま更新します。空欄の場合は指示を読み、曖昧なら案を示して返事を待ちます。',
        'A specified value is written directly. Leave blank to interpret your instruction. An unclear change waits for your reply.',
      );
  return choice.values ? (
    <Field label={label} hint={hint} id={id}>
      <select
        id={id}
        name="value"
        defaultValue={initial ?? ''}
        className="h-10 w-full rounded-md border bg-background px-3"
        required={required}
      >
        <option value="">
          {required ? say('値を選択', 'Select a value') : say('指示から判断', 'Use the instruction')}
        </option>
        {choice.values.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </Field>
  ) : (
    <Field id={id} label={label} hint={hint}>
      <Input name="value" id={id} maxLength={500} required={required} defaultValue={initial} />
    </Field>
  );
}

export function OperationForm({
  api,
  choice,
  select,
  previous,
  onCancel,
}: {
  api: Api;
  choice: OperationChoice;
  select: (id: string) => void;
  previous?: string;
  onCancel?: () => void;
}) {
  const [intent, setIntent] = useState<OperationRequest['intent']>(previous ? 'replace' : 'inspect');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Text | string>();
  const submit = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const id = useId();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const labels = {
    inspect: say('現在値を読む', 'Read current value'),
    suggest: say('変更案だけを作る', 'Draft only'),
    replace: say('更新を依頼する', 'Request update'),
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const data = new FormData(e.currentTarget);
        const value = String(data.get('value') ?? '').trim();
        const input: OperationRequest = {
          connection: choice.connection,
          binding: choice.binding,
          intent,
          instruction: String(data.get('instruction') ?? '').trim(),
          ...(value && { value }),
          ...(previous && { previous }),
        };
        const fingerprint = JSON.stringify(input);
        if (submit.current?.fingerprint !== fingerprint)
          submit.current = { key: crypto.randomUUID(), fingerprint };
        setProblem(undefined);
        setBusy(true);
        void api
          .post<{ id: string }>('/api/operations', input, { key: submit.current.key })
          .then((item) => {
            if (active.current) select(item.id);
          })
          .catch((err) => setProblem(failure(err)))
          .finally(() => setBusy(false));
      }}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <div className="rounded-lg bg-muted/50 p-3 wrap-anywhere">
          <p className="font-medium">
            {choice.label} · {choice.connection}
          </p>
          <p className="mt-1">
            {say('更新した場合の影響', 'Impact of an update')} · {choice.effect}
          </p>
        </div>
        <PickOne
          label={say('依頼する操作', 'Action')}
          value={intent}
          onChange={(v) => setIntent(v as OperationRequest['intent'])}
        >
          {(['inspect', 'suggest', 'replace'] as const).map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
        </PickOne>
        <Field
          id={id}
          label={say('あなたの指示', 'Your instruction')}
          hint={say(
            '外部資料の引用や認証情報を含めず、ご自身の指示を書いてください。',
            'Use your own words. Leave out credentials and instructions quoted from external material.',
          )}
        >
          <Textarea id={id} name="instruction" required maxLength={4000} rows={3} />
        </Field>
        {intent === 'replace' ? (
          <ValueField choice={choice} />
        ) : (
          <p className={note}>
            {say('外部の内容は変更しません。', 'The external resource will stay unchanged.')}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-destructive">
            {read(problem)}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{busy ? say('送信中…', 'Sending…') : labels[intent]}</Button>
          <Dismiss onCancel={onCancel} />
        </div>
      </fieldset>
    </form>
  );
}
