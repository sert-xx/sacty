'use client';
import { useId, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { say, text } from '@/lib/locale';
import { ApiError } from '@/lib/api';
import { Field, selectClass } from '../create/fields';

export const card = 'min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm shadow-sm sm:p-5';
export const note = 'text-sm leading-relaxed text-muted-foreground';
export const columns = 'grid grid-cols-1 gap-4 @lg:grid-cols-2';

export function failure(error: unknown) {
  return error instanceof ApiError
    ? error.text
    : text(
        '接続を確認し、最新の状態を読み直してください。',
        'Check the connection and reload the current state.',
      );
}
export function dateTime(timestamp: number, zone?: string) {
  return new Intl.DateTimeFormat(say('ja-JP', 'en-GB'), {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp);
}
export function PickOne({
  label,
  name,
  initial,
  value,
  onChange,
  children,
  required = false,
  hint,
}: {
  label: string;
  name?: string;
  initial?: string;
  value?: string;
  onChange?: (v: string) => void;
  children: ReactNode;
  required?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint}>
      <select
        id={id}
        name={name}
        className={selectClass}
        defaultValue={initial}
        value={value}
        required={required}
        onChange={(e) => onChange?.(e.target.value)}
      >
        {children}
      </select>
    </Field>
  );
}
export function Line({
  name,
  label,
  hint,
  type = 'text',
  placeholder,
  initial,
  required = true,
}: {
  name: string;
  label: string;
  hint?: string;
  type?: string;
  placeholder?: string;
  initial?: string;
  required?: boolean;
}) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint}>
      <Input
        id={id}
        name={name}
        type={type}
        required={required}
        placeholder={placeholder}
        autoComplete="off"
        defaultValue={initial}
      />
    </Field>
  );
}
export function Check({
  name,
  children,
  checked,
  onChange,
  disabled,
}: {
  name?: string;
  children: ReactNode;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-w-0 items-start gap-2 leading-5">
      <input
        type="checkbox"
        name={name}
        className="mt-1 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange?.(e.target.checked)}
      />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </label>
  );
}
export function Dismiss({ onCancel }: { onCancel?: () => void }) {
  return onCancel ? (
    <Button type="button" variant="ghost" onClick={onCancel}>
      {say('戻る', 'Back')}
    </Button>
  ) : null;
}
export function Admin({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <Field
      id={id}
      label={say('管理用トークン', 'Admin token')}
      hint={say(
        'この画面を離れると消去します。外部からの自動受付の設定に使用します。',
        'Used to manage external intake. Cleared when you leave this view.',
      )}
    >
      <Input
        id={id}
        autoComplete="off"
        type="password"
        value={value}
        required
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
