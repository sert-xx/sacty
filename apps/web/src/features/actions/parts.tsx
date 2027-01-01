'use client';

import { type ReactNode, type Ref, useId } from 'react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

export const NOTE_LIMIT = 1200;

export const selectClass =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm disabled:opacity-50';

export function Hint({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
      {children}
    </p>
  );
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2 border-l-2 border-primary bg-accent/50 px-3 py-2.5 text-accent-foreground">
      <h3 className="text-sm font-medium wrap-anywhere">{title}</h3>
      <div className="grid gap-2 text-sm leading-relaxed">{children}</div>
    </section>
  );
}

// 依頼者や担当が書いた原文。改行を保ち、画面の説明文と見分けられるようにする。
export function Quote({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap wrap-anywhere">{children}</p>
    </div>
  );
}

// 狭い画面では見出しの下に置き、長い本文に横幅をすべて使う。
export function Facts({ rows }: { rows: readonly (readonly [name: string, value: string | undefined])[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1.5">
      {/* 名前は言語で変わるので、行の並びで見分ける。 */}
      {rows.map(([name, value], index) =>
        value ? (
          <div key={index} className="grid min-w-0 sm:col-span-2 sm:grid-cols-subgrid">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">{value}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

export function TextField({
  label,
  value,
  onChange,
  hint,
  rows = 3,
  limit,
  required = false,
  placeholder,
  inputRef,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  rows?: number;
  limit?: number;
  required?: boolean;
  placeholder?: string;
  inputRef?: Ref<HTMLTextAreaElement>;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="leading-relaxed whitespace-pre-wrap wrap-anywhere">
        {label}
      </Label>
      <Textarea
        id={id}
        ref={inputRef}
        value={value}
        rows={rows}
        maxLength={limit}
        required={required}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && <Hint id={`${id}-hint`}>{hint}</Hint>}
    </div>
  );
}
