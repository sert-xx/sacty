import type { Task } from '@sacty/contracts/task';
import type { ChangeRisk } from '@sacty/contracts/reviews';

/** A floor for the assessment. Size alone says nothing about the consequences. */
export function assessChange(
  files: readonly string[],
  patch: string,
  gaps: readonly string[],
  opinion?: ChangeRisk,
): ChangeRisk {
  const missing = [...new Set([...gaps, ...(opinion?.gaps ?? [])])];
  const added = patch
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++ '))
    .join('\n');
  const destructive =
    /\b(?:drop\s+(?:table|database|column|schema)|truncate\s+(?:table\s+)?\w+|delete\s+from|removeColumn|dropTable|dropColumn)\b/i.exec(
      added,
    );
  if (destructive)
    return {
      level: 'high',
      impact: '保存済みのデータを失う可能性があります',
      evidence: '削除を伴う変更を検出しました（' + destructive[0].slice(0, 50) + '）',
      gaps: missing,
      check: '対象範囲と、復元手順を実データ相当で確認してください',
    };
  const sensitive = files.find((file) =>
    /(^|[./_-])(?:auth(?:orization|entication)?|acl|iam|permissions?|roles?|migrations?|secrets?)([./_-]|$)/i.test(
      file,
    ),
  );
  if (sensitive || /\bGRANT\s+(ALL|UPDATE|INSERT|DELETE)|\bchmod\s+777\b/i.test(added))
    return {
      level: 'high',
      impact: '権限または永続データへの影響があります',
      evidence: sensitive ?? '権限の付与を含みます',
      gaps: missing,
      check: '許可しない利用者の動作と変更を戻す手順を確認してください',
    };
  if (opinion?.level === 'high') return { ...opinion, gaps: missing };
  if (!files.length || !patch.trim() || missing.length)
    return {
      level: 'unknown',
      impact: opinion?.impact ?? '影響の評価に必要な資料が不足しています',
      evidence: opinion?.evidence ?? '変更内容か検証記録が不足しています',
      gaps: missing,
      check: opinion?.check ?? '未確認の差分と検証結果を確認してください',
    };
  if (opinion) return { ...opinion, gaps: missing };
  const durable = files.find((file) =>
    /(?:^|\/)(?:api|schema|contracts?|public|db|types?|storage)(?:[/.]|$)|\.(?:proto|sql)$|(?:^|\/)package\.json$/i.test(
      file,
    ),
  );
  if (durable)
    return {
      level: 'medium',
      impact: '既存の利用先との互換性に影響する可能性があります',
      evidence: durable,
      gaps: [],
      check: '旧版との併用と切り戻しを確認してください',
    };
  const narrow = files.every((file) =>
    /^(?:docs|tests?|spec)\/|\.(?:md|mdx|rst|txt)$|[.](?:test|spec)\./i.test(file),
  );
  return narrow
    ? {
        level: 'low',
        impact: '資料またはテストに限定された変更です',
        evidence: '実行コードの変更なし。設定済みの検証を通過しました',
        gaps: [],
        check: '記述と現在の仕様が一致するか確認してください',
      }
    : {
        level: 'medium',
        impact: '実行時の挙動が変わる可能性があります',
        evidence: '実行コードの変更を含み、設定済みの検証を通過しました',
        gaps: [],
        check: '主な利用経路と、以前の入力での挙動を確認してください',
      };
}

export function currentRisk(task: Task, candidate = task.candidate): ChangeRisk | undefined {
  const risk = task.change_risk;
  if (
    !risk ||
    risk.id !== candidate?.id ||
    risk.digest !== candidate.digest ||
    risk.seal !== task.check_seal ||
    task.pr_status === 'changed'
  )
    return;
  const { level, impact, evidence, gaps, check } = risk;
  return { level, impact, evidence, gaps, check };
}
export const riskLabel = { low: '低', medium: '中', high: '高', unknown: '評価不能' } as const;
export function riskText(risk: ChangeRisk): string {
  return [
    'リスク ' + riskLabel[risk.level] + '　' + risk.impact,
    '根拠　' + risk.evidence,
    ...(risk.gaps.length ? ['未確認　' + risk.gaps.join('、')] : []),
    '人が確認する箇所　' + risk.check,
  ].join('\n');
}
