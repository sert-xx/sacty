import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';

const selectLook =
  'w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive md:text-sm';

export const selectClass = `h-9 ${selectLook}`;

/**
 * 選んだ文を重ねて示す選択欄。高さを重ねた文に合わせ、閉じた欄の文字だけを消す。
 * color を消すと矢印も消えるブラウザがあるので、文字の塗りだけを替え、開いた一覧の文字は元に戻す。
 */
const wholeClass = `peer col-start-1 row-start-2 h-full ${selectLook} [-webkit-text-fill-color:transparent] *:[-webkit-text-fill-color:currentcolor]`;

/** 補足の id。入力欄の aria-describedby から参照する。 */
export const hintId = (id: string) => `${id}-hint`;

interface FieldProps {
  id: string;
  label: string;
  hint?: ReactNode;
  /** 名前、入力欄、補足の並べ方。 */
  layout?: string;
  children: ReactNode;
}

export function Field({ id, label, hint, layout = 'space-y-1.5', children }: FieldProps) {
  return (
    <div className={`min-w-0 ${layout}`}>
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
  hint?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** 選んだ文が欄より長くても、途中で切らず、欄の中で折り返して全文を示す。 */
  whole?: boolean;
  onChange: (value: string) => void;
}

/** 欄の名前から決まる、id とエラーの結び付け。 */
export type FieldMark = Pick<SelectFieldProps, 'id' | 'name' | 'invalid' | 'describedBy'>;

/** 選ぶものがない項目。入力欄と同じ並びで、決まっている内容だけを示す。 */
export function Readout({ label, children }: { label: string; children: ReactNode }) {
  return (
    <dl className="min-w-0 space-y-1.5 text-sm">
      <dt className="leading-normal font-medium">{label}</dt>
      <dd className="py-1.5 wrap-anywhere">{children}</dd>
    </dl>
  );
}

export function SelectField(props: SelectFieldProps) {
  const { id, name, label, value, options, hint, disabled, invalid, describedBy, whole, onChange } = props;
  // 重ねる文がないときは、欄の文字も消さない。
  const chosen = whole ? options.find(([key]) => key === value)?.[1] : undefined;
  return (
    <Field id={id} label={label} hint={hint} layout={chosen ? 'grid grid-cols-1 gap-1.5' : undefined}>
      <select
        id={id}
        name={name}
        className={chosen ? wholeClass : selectClass}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={[hint && hintId(id), describedBy].filter(Boolean).join(' ') || undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      {/* 読み上げでは選択欄の値として全文が分かる。1 行なら、ほかの選択欄と同じ高さになる。 */}
      {chosen ? (
        <p
          aria-hidden="true"
          className="pointer-events-none col-start-1 row-start-2 py-1.5 pr-8 pl-3.75 text-base leading-6 wrap-anywhere peer-disabled:opacity-60 md:text-sm"
        >
          {chosen}
        </p>
      ) : null}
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
      <summary className="flex min-w-0 list-none items-center gap-2 rounded-sm py-3 text-sm [&::-webkit-details-marker]:hidden">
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
