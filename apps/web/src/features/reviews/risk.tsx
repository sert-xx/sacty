import type { ChangeRisk } from '@sacty/contracts/reviews';
import { say } from '@/lib/locale';
export function Risk({ risk }: { risk: ChangeRisk }) {
  const levels = {
    low: say('低', 'Low'),
    medium: say('中', 'Medium'),
    high: say('高', 'High'),
    unknown: say('評価不能', 'Unknown'),
  };
  return (
    <section className="space-y-2 rounded-lg bg-muted/65 p-3 text-sm wrap-anywhere">
      <div className="flex items-center gap-3">
        <h3 className="font-semibold">{say('変更のリスク', 'Change risk')}</h3>
        <span className={risk.level === 'high' ? 'font-semibold text-destructive' : 'font-semibold'}>
          {levels[risk.level]}
        </span>
      </div>
      <p>{risk.impact}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{say('根拠', 'Evidence')}</dt>
        <dd>{risk.evidence}</dd>
        <dt className="text-muted-foreground">{say('未確認', 'Not verified')}</dt>
        <dd>{risk.gaps.join(' / ') || say('申告なし', 'None reported')}</dd>
        <dt className="text-muted-foreground">{say('確認箇所', 'Check')}</dt>
        <dd>{risk.check}</dd>
      </dl>
    </section>
  );
}
