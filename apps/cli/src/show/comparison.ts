import type { Comparison } from '@sacty/contracts/task';

import { row } from '../extra/output.js';

/** Describes the examples that a check printed on the base and on the current version. */
export function comparisonLines({ check, rows = [] }: Comparison, full: boolean): string[] {
  const label = `検証 ${check} の動作比較`;
  if (rows.length === 0) return [row(label, '同じ入力と環境で比較できません。')];
  const changed = rows.filter(({ before, after }) => before !== after).length;
  const summary = `${rows.length} 例中 ${changed} 例に変化（比較表は自動判定に使いません）`;
  if (!full) return [row(label, summary)];
  return [
    row(label, summary),
    // The quotes make an empty value visible.
    ...rows.map(({ input, before, after }) =>
      row(`  ${JSON.stringify(input)}`, `変更前 ${JSON.stringify(before)} → 候補 ${JSON.stringify(after)}`),
    ),
  ];
}
