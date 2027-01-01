'use client';

import { CircleAlert, ExternalLink, FileText } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useFormFocus } from '@/lib/form-focus';
import { say } from '@/lib/locale';
import { type Failure, failureText, refLabel } from './model';

export interface Operation {
  busy: boolean;
  error: string;
  run: (work: () => Promise<void>) => Promise<void>;
  mounted: () => boolean;
}

/** 状態の反映より早い連打も止めるため、実行中かどうかは ref でも持つ。 */
export function useOperation(): Operation {
  const running = useRef(false);
  const alive = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const error = failureText(failure);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const mounted = useCallback(() => alive.current, []);
  const run = useCallback(async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (cause) {
      setFailure({ cause });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return useMemo(() => ({ busy, error, run, mounted }), [busy, error, run, mounted]);
}

export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 border-t py-6 first:border-t-0 first:pt-0">
      <h2 id={id} className="text-base">
        {title}
        {note && <span className="ml-2 text-sm font-normal text-muted-foreground">{note}</span>}
      </h2>
      {children}
    </section>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-sm wrap-anywhere text-muted-foreground">{children}</p>;
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 border-l-2 border-warning bg-muted/40 py-3 pr-4 pl-3 text-sm">
      <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1 wrap-anywhere">
        <p className="font-semibold">{title}</p>
        <p>{children}</p>
      </div>
    </div>
  );
}

export function ErrorText({ children }: { children: string }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm wrap-anywhere text-destructive">
      {children}
    </p>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return <p className="text-sm whitespace-pre-wrap wrap-anywhere">{children}</p>;
}

export function Code({ label, children }: { label: string; children: string }) {
  return (
    <pre
      // キーボードだけでも領域内をスクロールできるようにする。
      tabIndex={0}
      role="region"
      aria-label={label}
      className="max-h-96 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere"
    >
      {children}
    </pre>
  );
}

export function Bullets({ items, ordered = false }: { items: string[]; ordered?: boolean }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag className={`space-y-1 pl-5 text-sm wrap-anywhere ${ordered ? 'list-decimal' : 'list-disc'}`}>
      {items.map((item, index) => (
        <li key={`${index} ${item}`}>{item}</li>
      ))}
    </Tag>
  );
}

export function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
      {/* 項目名は言語で変わるので、並びの位置で見分ける。 */}
      {rows.map(([name, value], index) => (
        <div key={index} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="mb-1 wrap-anywhere sm:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Fold({ summary, open, children }: { summary: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="text-sm">
      <summary className="rounded-sm py-1 font-medium wrap-anywhere">{summary}</summary>
      <div className="space-y-3 pt-2 pb-1">{children}</div>
    </details>
  );
}

export function TextButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="link"
      disabled={disabled}
      onClick={onClick}
      className="h-auto min-w-0 shrink justify-start p-0 text-left whitespace-normal wrap-anywhere"
    >
      {children}
    </Button>
  );
}

export function RefButton({
  target,
  label,
  onOpen,
}: {
  target: string;
  label?: string;
  onOpen: (ref: string) => void;
}) {
  return (
    <TextButton onClick={() => onOpen(target)}>
      <FileText aria-hidden="true" />
      {label ?? refLabel(target)}
    </TextButton>
  );
}

/** href には、許可した形式と照合した URL だけを渡す。 */
export function OuterLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 rounded-sm text-sm font-medium wrap-anywhere hover:underline"
    >
      {children}
      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="sr-only">{say('（新しいタブで開きます）', ' (opens in a new tab)')}</span>
    </a>
  );
}

export const selectClass =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-base disabled:opacity-50 md:text-sm';

type FieldProps = { id: string; 'aria-describedby': string | undefined };

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (props: FieldProps) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, 'aria-describedby': hint ? hintId : undefined })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function ReadDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8">{title}</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-5">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** 送信中は閉じる操作と入力を止める。外側の押し間違いでは入力を失わない。 */
export function FormDialog({
  title,
  step = '',
  submit,
  cancel = say('戻る', 'Back'),
  operation,
  blocked = '',
  danger = false,
  wide = false,
  extra,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  /** 段階が進む画面での、今の段階。題名は言語でも変わるため、見出しへの移動はこの値で決める。 */
  step?: string;
  submit: string;
  cancel?: string | null;
  operation: Operation;
  /** 送信できない理由。空なら送信できる。 */
  blocked?: string;
  danger?: boolean;
  wide?: boolean;
  extra?: ReactNode;
  onSubmit: (form: HTMLFormElement) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { busy, error } = operation;
  const heading = useFormFocus(busy, step);
  const handle = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && !blocked) onSubmit(event.currentTarget);
  };
  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className={wide ? 'sm:max-w-3xl' : undefined}>
        <DialogHeader ref={heading} tabIndex={-1}>
          <DialogTitle className="pr-8">{title}</DialogTitle>
        </DialogHeader>
        <form autoComplete="off" onSubmit={handle} className="min-w-0 space-y-4">
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {children}
          </fieldset>
          <ErrorText>{error || (busy ? '' : blocked)}</ErrorText>
          <DialogFooter>
            {cancel && (
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {cancel}
              </Button>
            )}
            {extra}
            <Button
              type="submit"
              variant={danger ? 'destructive' : 'default'}
              disabled={busy || Boolean(blocked)}
            >
              {busy ? say('処理中…', 'Working…') : submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
