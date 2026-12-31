import type { ReactNode } from 'react';
import { say } from '@/lib/locale';
import { modeLabels, modeNote, type Plan } from './draft';
import { SelectField } from './fields';
import { kindNote, kindsOf, othersNote } from './kinds';

interface KindFieldProps {
  id: string;
  plan: Plan;
  /** 選んでいたが今は選べない種類の名前。選び直すまで、別の種類を選んだようには見せない。 */
  lost: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (mode: string) => void;
}

/** 種類の選択。よく使うものは説明と一緒に並べ、ほかは「ほかの種類」から選ぶ。 */
export function KindField({ id, plan, lost, invalid, describedBy, onChange }: KindFieldProps) {
  const kinds = kindsOf(plan);
  const { main, others } = kinds;
  const further = !lost && others.includes(plan.mode);
  const lostId = `${id}-lost`;
  return (
    <fieldset
      role="radiogroup"
      aria-invalid={invalid || undefined}
      aria-describedby={[lost && lostId, describedBy].filter(Boolean).join(' ') || undefined}
      className="min-w-0"
    >
      <legend className="mb-1.5 text-sm font-medium">{say('種類', 'Kind of task')}</legend>
      {lost ? (
        <p id={lostId} role="status" className="mb-2 border-l-2 border-warning pl-3 text-sm wrap-anywhere">
          {say(
            `「${lost}」は、このプロジェクトでは今は使えません。種類を選び直してください。`,
            `“${lost}” cannot be used with this project right now. Choose another kind of task.`,
          )}
        </p>
      ) : null}
      <div className="divide-y divide-border border-y border-border">
        {main.map((mode) => (
          <Choice
            key={mode}
            id={`${id}-${mode}`}
            value={mode}
            label={modeLabels[mode]}
            note={kindNote(plan, mode)}
            checked={!lost && plan.mode === mode}
            onSelect={() => onChange(mode)}
          />
        ))}
        {others.length ? (
          <Choice
            id={`${id}-other`}
            value="other"
            label={say('ほかの種類', 'Other kinds')}
            note={further ? modeNote(plan) : othersNote(kinds)}
            checked={further}
            onSelect={() => onChange(others[0])}
          >
            {further ? (
              <SelectField
                id={`${id}-others`}
                name="other-mode"
                label={say('種類を指定', 'Specify the kind')}
                value={plan.mode}
                options={others.map((mode) => [mode, modeLabels[mode]])}
                onChange={onChange}
              />
            ) : null}
          </Choice>
        ) : null}
      </div>
    </fieldset>
  );
}

interface ChoiceProps {
  id: string;
  value: string;
  label: string;
  note: string;
  checked: boolean;
  onSelect: () => void;
  children?: ReactNode;
}

function Choice({ id, value, label, note, checked, onSelect, children }: ChoiceProps) {
  const nameId = `${id}-name`;
  const noteId = `${id}-note`;
  return (
    <div className="min-w-0 py-2.5">
      {/* 説明まで読み上げの名前に含めないよう、名前と説明を分けて結び付ける。 */}
      <label className="flex min-w-0 cursor-pointer gap-3 text-sm">
        <input
          type="radio"
          name="mode"
          value={value}
          checked={checked}
          aria-labelledby={nameId}
          aria-describedby={noteId}
          className="mt-1 size-4 shrink-0 accent-primary"
          onChange={onSelect}
        />
        <span className="min-w-0 wrap-anywhere">
          <span id={nameId} className="block font-medium">
            {label}
          </span>
          <span id={noteId} className="block text-muted-foreground">
            {note}
          </span>
        </span>
      </label>
      {children ? <div className="mt-2 max-w-sm pl-7">{children}</div> : null}
    </div>
  );
}
