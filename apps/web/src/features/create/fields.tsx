import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';

export const selectClass =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive md:text-sm';

/** 補足の id。入力欄の aria-describedby から参照する。 */
export const hintId = (id: string) => `${id}-hint`;

interface FieldProps {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}

export function Field({ id, label, hint, children }: FieldProps) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={hintId(id)} className="text-xs wrap-anywhere text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export type Option = [value: string, label: string];

/** 登録名をそのまま表示する選択肢。first は「自動」などの先頭の項目。 */
export function named(names: string[], first?: string): Option[] {
  const options = names.map((name): Option => [name, name]);
  return first ? [['', first], ...options] : options;
}

interface SelectFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  options: Option[];
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
}

export function SelectField(props: SelectFieldProps) {
  const { id, name, label, value, options, disabled, invalid, describedBy, onChange } = props;
  return (
    <Field id={id} label={label}>
      <select
        id={id}
        name={name}
        className={selectClass}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );
}

interface SectionProps {
  title: string;
  note?: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/** 必要なときだけ開く欄。開閉はブラウザに任せ、再描画では閉じない。 */
export function Section({ title, note, onOpenChange, children }: SectionProps) {
  return (
    <details
      className="min-w-0 border-t border-border open:[&>summary>svg]:rotate-90"
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
    >
      <summary className="flex min-w-0 list-none items-center gap-2 rounded-sm py-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform"
        />
        <span className="shrink-0 font-medium">{title}</span>
        {note ? <span className="min-w-0 truncate text-muted-foreground">{note}</span> : null}
      </summary>
      <div className="min-w-0 space-y-4 pb-4">{children}</div>
    </details>
  );
}
