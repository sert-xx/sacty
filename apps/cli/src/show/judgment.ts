import { ControllerReport, type ResponseUse, Stage, type Verdict } from '@sacty/contracts/policy';
import type { Detail, Reconsideration, Withdrawal } from '@sacty/contracts/task';
import { caption } from '@sacty/domain/behavior';
import { observerLenses } from '@sacty/domain/policy';

import { row } from '../extra/output.js';
import { reviewLabel } from './labels.js';

/** The decisions command has all of them. */
const recentWithdrawals = 3;

export const verdictNames: Readonly<Record<Verdict, string>> = {
  pass: '合格',
  change: '要修正',
  unsure: '回答待ち',
  needs_check: '検証の追加待ち',
  pending: '未確定',
};
/** What became of a problem that an earlier decision had adopted. */
const earlierNames: Readonly<Record<ResponseUse, string>> = {
  fix: '修正が必要',
  keep: '解消と判断',
  dismiss: '撤回',
  ask: '確認',
};

/** The conclusion that applies now. Everything that led to it belongs to the decisions command. */
export function judgmentLines(detail: Detail): string[] {
  const { task, judgment } = detail;
  const lines = [
    ...reconsiderationLines(detail.reconsideration),
    ...withdrawalLines(task.id, detail.withdrawn ?? []),
    ...measurementLines(detail),
  ];
  if (judgment !== undefined) lines.push(...conclusionLines(detail));
  else if (task.measuring !== undefined) {
    lines.push(row('操作の比較', '未完了です。総合判断は未確定です。'));
  } else if (task.stage === Stage.observe || task.stage === Stage.decide) {
    const total = observerLenses().length;
    const received = total - (detail.decision.missing ?? []).length;
    lines.push(row(`観測 ${received}/${total}`, '総合判断は未確定です。'));
  }
  const recorded = [task.decisions, task.amendments].some((items = []) => items.length > 0);
  const answered = [task.reports, task.answers].some((items = {}) => Object.keys(items).length > 0);
  if (recorded || answered) lines.push(row('判断の詳細', `decisions ${task.id}`));
  return lines;
}

function reconsiderationLines(notice: Reconsideration | undefined): string[] {
  if (notice === undefined) return [];
  return [
    row('注意', '操作の比較だけでは、以前の指摘の解消を確認できていません。'),
    '  値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。',
    row('  以前の判断', notice.previous),
    row('  当時の比較', notice.then),
    row('  今回の比較', notice.now),
    row('  根拠の原文', notice.quote),
    row('  今回の説明', notice.reason),
  ];
}

/** Shown before an approval, so that nobody overlooks a problem that was dropped. */
function withdrawalLines(id: string, withdrawals: readonly Withdrawal[]): string[] {
  if (withdrawals.length === 0) return [];
  const lines = [
    row(
      '注意',
      `以前に直すと決めた問題を ${withdrawals.length} 件撤回しています。納品前に理由を確認してください。`,
    ),
  ];
  const recent = withdrawals.slice(0, recentWithdrawals);
  for (const { example, expected, source, amended, reason, rejected } of recent) {
    lines.push(row('  問題例', example), row('    必要だった結果', expected));
    if (source) {
      const later = amended === true ? '（その後に条件の訂正あり）' : '';
      lines.push(row('    当時の根拠', source + later));
    }
    lines.push(row('    撤回の理由', reason));
    if (rejected === true) {
      lines.push(row('    現在の扱い', '人が判断を不採用にしたため、この撤回は無効です。'));
    }
  }
  const left = withdrawals.length - recentWithdrawals;
  return [...lines, row(left > 0 ? `  残り ${left} 件と根拠` : '  根拠と経過', `decisions ${id}`)];
}

function measurementLines(detail: Detail): string[] {
  const { task, current_behavior_id: id, watched_values: watched = [] } = detail;
  const run = id === undefined ? undefined : task.behavior?.find((known) => known.id === id);
  if (id === undefined || run === undefined) return [];
  const lines = [row('操作の比較', caption(run))];
  if (run.status === 'same' || run.status === 'different') {
    lines.push('  この入力での結果です。他の操作はこの比較では未測定です。');
  }
  const differences = detail.behavior_differences?.[id] ?? [];
  lines.push(...differences.map((difference) => `  ${difference}`));
  return [...lines, ...watched.map((value) => row('修正した値の推移', value))];
}

function conclusionLines({ task, judgment }: Detail): string[] {
  if (judgment === undefined) return [];
  const { verdict, action, responses } = judgment;
  const lines = [row(`${reviewLabel(task)} · ${verdictNames[verdict]}`, action)];
  const observed = new Map<ResponseUse, number>();
  const earlier = new Map<ResponseUse, number>();
  for (const { ref, use, reason } of responses) {
    // Its reason explains why a measured difference is acceptable.
    if (ref === `${ControllerReport.comparison}-1` && use === 'dismiss') {
      lines.push(row('比較の判断', reason));
      continue;
    }
    const uses = ref.startsWith(`${ControllerReport.earlier}-`) ? earlier : observed;
    uses.set(use, (uses.get(use) ?? 0) + 1);
  }
  if (observed.size > 0) {
    const [fixed, dismissed, asked] = (['fix', 'dismiss', 'ask'] as const).map((use) => observed.get(use) ?? 0);
    lines.push(row('指摘の採否', `修正 ${fixed} / 見送り ${dismissed} / 確認 ${asked}`));
  }
  if (earlier.size > 0) {
    const counts = (['fix', 'keep', 'dismiss', 'ask'] as const)
      .filter((use) => earlier.has(use))
      .map((use) => `${earlierNames[use]} ${earlier.get(use) ?? 0}`);
    lines.push(row('以前の問題', counts.join(' / ')));
  }
  return lines;
}
