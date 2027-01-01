import type { Sample } from '@sacty/contracts/job';
import { SampleStatus } from '@sacty/contracts/job';
import type { Report } from '@sacty/contracts/policy';
import { ControllerReport } from '@sacty/contracts/policy';
import type { BehaviorRun } from '@sacty/contracts/task';
import { BehaviorStatus, BehaviorTrend } from '@sacty/contracts/task';

import { bindObservation } from '../policy.js';
import { comparable } from './run.js';
import { measuredChanges } from './values.js';

const maxRows = 3;
const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const sampleLabels: Readonly<Record<SampleStatus, string>> = {
  ok: '同じ結果を2回確認',
  unstable: '再実行で結果が変化',
  invalid: '出力形式を確認できず',
  unavailable: '実行できず',
  timeout: '時間切れ',
};

export function sampleLabel({ status }: Sample): string {
  return sampleLabels[status];
}

/**
 * One line for a person. JSON text keeps its meaning, because only characters
 * that could hide or reorder the rest are replaced by their JSON escapes.
 */
export function visible(text: string, limit: number): string {
  const escaped = text.replace(invisible, (char) =>
    Array.from(
      { length: char.length },
      (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`,
    ).join(''),
  );
  const points = [...escaped.trim()];
  return points.length <= limit ? points.join('') : `${points.slice(0, limit - 1).join('')}…`;
}

/** The outcome in words. It never says whether a difference was intended. */
export function caption({ status, trend, before, after }: BehaviorRun): string {
  switch (status) {
    case undefined:
      return '操作の結果はまだありません。';
    case BehaviorStatus.skipped:
      return '今回の操作は対象外です。';
    case BehaviorStatus.noInput:
      return '操作の提案を取得できず、比較できませんでした。';
    case BehaviorStatus.unknown:
      if (before === undefined || after === undefined) return '測定記録が揃っていません。';
      return `判定できない測定があります。原版は${sampleLabel(before)}、候補は${sampleLabel(after)}。`;
    case BehaviorStatus.unstableBase:
      return '原版の測定結果が前回と異なります。単純に比較できません。';
    case BehaviorStatus.same:
      return `同じ操作で原版と候補の出力は一致しました。${trendText(trend)}`;
    case BehaviorStatus.different:
      return `同じ操作で原版と候補の出力が変わりました。${trendText(trend)}`;
  }
}

function trendText(trend: BehaviorTrend | undefined): string {
  switch (trend) {
    case undefined:
      return '';
    case BehaviorTrend.returned:
      return '一度変わった結果が以前の値に戻りました。';
    case BehaviorTrend.changed:
      return '前の候補とも異なります。';
    case BehaviorTrend.unchanged:
      return '前の候補と同じ出力です。';
  }
}

/** Shows a missing field apart from null. */
export function valueText(value: string | undefined, limit: number): string {
  return value === undefined ? '（なし）' : visible(value, limit);
}

/** The first differences for display. Never base a decision on this limit. */
export function differences(run: BehaviorRun): string[] {
  const changes = measuredChanges(run);
  const rows = changes.slice(0, maxRows).map(({ path, before, after }) => {
    const [left, right] = [valueText(before, 64), valueText(after, 64)];
    const summary = left === right ? '値が異なります（詳細は記録を参照）' : `${left} → ${right}`;
    return `${visible(path, 80)}\u3000${summary}`;
  });
  if (changes.length > maxRows) rows.push(`ほか${changes.length - maxRows}箇所`);
  return rows;
}

/**
 * The signal that every decision has to answer, even if the versions agree or
 * could not be compared. `target` identifies the version with its amendments.
 */
export function comparisonReport(run: BehaviorRun, target: string): Report {
  let fact = caption(run);
  let impact = 'この比較で動作は確認できません。別の検証と合わせて扱いを明記してください。';
  if (comparable(run)) {
    fact += ` 原版 ${valueText(run.before?.value, 58)} ／ 候補 ${valueText(run.after?.value, 58)}`;
    impact = '依頼と既存の使い方に照らし、意図した結果か判断してください。';
  }
  const signal = { file: '', line: 0, fact: visible(fact, 240), impact, uncertainty: '' };
  return bindObservation(
    { summary: run.summary ?? '', signals: [signal] },
    ControllerReport.comparison,
    target,
  );
}
