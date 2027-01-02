import { say } from '@/lib/locale';
import { modeLabels, type Plan } from './draft';
import { SelectField, type Option } from './fields';
import { kindNote, supportsRepeat } from './kinds';
import type { LinkKind } from './linked-services';

interface KindFieldProps {
  id: string;
  plan: Plan;
  lost: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (mode: string) => void;
  linked?: LinkKind;
  extra?: boolean;
  repeating?: boolean;
}
export function KindField({
  id,
  plan,
  lost,
  invalid,
  describedBy,
  onChange,
  linked,
  extra,
  repeating,
}: KindFieldProps) {
  const options: Option[] = plan.modes
    .filter((m) => !repeating || supportsRepeat(m))
    .map((m) => [m, modeLabels[m]]);
  if (extra && !repeating)
    options.push(
      ['review', say('PR レビュー', 'Review a PR')],
      ['ticket', say('チケットから取り込む', 'Import from a ticket')],
    );
  if (lost) options.unshift(['', lost]);
  return (
    <div className="min-w-0 space-y-2">
      <SelectField
        id={id}
        name="mode"
        label={say('依頼の種類', 'Kind of task')}
        value={linked ?? (lost ? '' : plan.mode)}
        options={options}
        invalid={invalid}
        describedBy={describedBy}
        onChange={onChange}
        whole
      />
      {!linked &&
        (lost ? (
          <p role="status" className="text-sm text-warning">
            {say(
              `「${lost}」は、このプロジェクトでは今は使えません。種類を選び直してください。`,
              `“${lost}” cannot be used with this project right now. Choose another kind of task.`,
            )}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{kindNote(plan, plan.mode)}</p>
        ))}
    </div>
  );
}
