'use client';

import { type FormEvent, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Navigation } from '@/features/detail/parts';
import type { Api } from '@/lib/api';
import { useFormFocus } from '@/lib/form-focus';
import type { ActionKind, Detail } from '@/lib/types';
import type { Target } from './contract';
import { type ActionFields, describeFailure, InputError, sendAction, statusOf } from './request';

// ダイアログを開いている間、フッターが渡す状態と操作。detail は常に最新の取得結果。
export interface ActionSession {
  api: Api;
  detail: Detail;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  settle: (kind: ActionKind, updated: Target) => void;
  refresh: () => void;
  close: () => void;
  // 何も送らずに閉じ、閉じ終えてから本文の該当箇所を開く。
  leave: (visit: (navigation: Navigation) => void) => void;
}

export interface ActionDialogProps {
  session: ActionSession;
}

// 開いた時点の内容。背後で再取得されても、読んでいる内容と送る版を入れ替えない。
export function useOpened(session: ActionSession): Detail {
  const [opened] = useState(session.detail);
  return opened;
}

export function sendFrom(
  session: ActionSession,
  opened: Detail,
  kind: ActionKind,
  fields?: ActionFields,
): Promise<Target> {
  return sendAction(session.api, opened.task, session.detail.task, kind, fields);
}

// 見出しとボタンを残し、間の本文だけをスクロールさせる枠。
// 本文を出す高さが残らないほど低い画面では、上限を外して全体をスクロールさせる。
export const dialogFrame = 'flex min-w-0 flex-col gap-4 [@media(min-height:24rem)]:max-h-[calc(100dvh-4rem)]';

export function ActionForm({
  session,
  opened,
  kind,
  title,
  submitLabel = title,
  danger = false,
  keepsInput = false,
  send,
  children,
}: {
  session: ActionSession;
  opened: Detail;
  kind: ActionKind;
  title: string;
  submitLabel?: string;
  danger?: boolean;
  keepsInput?: boolean;
  send: () => Promise<Target>;
  children: ReactNode;
}) {
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const { busy } = session;
  const stale = !busy && !done && opened.task.revision !== session.detail.task.revision;
  // 受理された後は閉じるだけなので、フォーカスを戻さない。
  const heading = useFormFocus(busy || done, kind);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (done) return;
    void session.run(async () => {
      setError('');
      let updated: Target;
      try {
        updated = await send();
      } catch (cause) {
        setError(describeFailure(cause, keepsInput));
        // 公開の失敗のように、エラーを返しても版が進む操作がある。
        if (!(cause instanceof InputError) && statusOf(cause) !== 401) session.refresh();
        return;
      }
      setDone(true);
      session.settle(kind, updated);
    });
  };

  return (
    <form onSubmit={submit} className={dialogFrame}>
      <DialogHeader ref={heading} tabIndex={-1} className="pr-8">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="wrap-anywhere">{opened.task.input.title}</DialogDescription>
      </DialogHeader>
      {/* fieldset 自体をスクロールさせると、長い本文が枠からあふれ、下のボタンに重なる。 */}
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1 leading-relaxed">
        <fieldset disabled={busy || done} className="grid min-w-0 gap-4">
          {children}
        </fieldset>
      </div>
      {error ? (
        <p role="alert" className="text-sm leading-relaxed text-destructive wrap-anywhere">
          {error}
        </p>
      ) : (
        stale && (
          <p role="status" className="text-sm leading-relaxed text-muted-foreground">
            確認中にタスクが更新されました。この内容のままでは送信できません。一度閉じて、最新の状態を確認してください。
          </p>
        )
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={session.close}>
          戻る
        </Button>
        <Button
          type="submit"
          variant={danger ? 'destructive' : 'default'}
          disabled={busy || done}
          aria-busy={busy}
        >
          {busy ? '処理中…' : submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
