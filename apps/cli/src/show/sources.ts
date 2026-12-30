import type { Detail, QuoteChange, SourceChange, SourceOutline } from '@sacty/contracts/task';

import { row } from '../extra/output.js';

/**
 * Reports newer editions of the artifacts that a task refers to. The task keeps
 * its editions, so each new one is only offered for another request.
 */
export function sourceLines(detail: Detail): string[] {
  const { task, source_changes: changes = [], source_warning: warning } = detail;
  const lines = warning ? [row('参照元を要確認', warning)] : [];
  if (changes.length === 0) return lines;
  lines.push(
    '参照資料に新しい版があります。元の判断は固定したままです。引用位置だけでは影響の有無は分かりません。',
  );
  for (const change of changes) {
    const label = change.ancestor === true ? '間接の出典' : '参照元';
    lines.push(row(label, `${change.ref} → ${change.latest}`));
    if (change.status === 'unavailable') lines.push('  新版の記録を照合できません。');
    else if (change.status === 'withdrawn') lines.push('  新版の引き継ぎは停止中です。');
    else {
      lines.push(...contentLines(change));
      lines.push(...offerLines(change, task.input.project, task.input.from ?? []));
    }
  }
  return lines;
}

function contentLines({ status, before, after, quotes = [] }: SourceChange): string[] {
  if (status === 'internal') {
    return ['  内部資料のため比較本文は省略します。元の依頼で確認してください。'];
  }
  return [
    ...outlineLines('使用した版', before),
    ...outlineLines('新版', after),
    ...(quotes.length === 0 ? ['  この版への引用記録はありません。原文を見比べてください。'] : []),
    ...quotes.map(quoteLine),
  ];
}

function outlineLines(label: string, outline: SourceOutline | undefined): string[] {
  if (outline === undefined) return [];
  const { kind, summary, correction, conditions = [] } = outline;
  const lines = [row(`  ${label}`, kind, summary)];
  if (correction) lines.push(row('  補足', correction));
  return [...lines, ...conditions.map((condition) => row('  条件', condition))];
}

function quoteLine(change: QuoteChange): string {
  const { used_by: user, condition, line = 0, quote } = change;
  const scope = condition ? `引用時の条件「${condition}」` : '全体';
  return row(`  ${user || 'この依頼'} · ${scope}`, `${line} 行目「${quote}」→ ${position(change)}`);
}

function position({ position: found, new_line: line = 0 }: QuoteChange): string {
  switch (found) {
    case 'same':
      return '同じ行';
    case 'moved':
      return `${line} 行目へ移動`;
    case 'ambiguous':
      return '複数の行に該当';
    case 'missing':
      return '見つかりません';
  }
}

function offerLines({ ref, latest }: SourceChange, project: string, from: readonly string[]): string[] {
  if (from.includes(latest)) return ['  新版も直接選択済みです。'];
  const direct = from.includes(ref);
  const refs = direct ? from.map((known) => (known === ref ? latest : known)) : [...from, latest];
  const command = `create -project ${project} -from ${refs.join(' -from ')} -title '…'`;
  return [
    ...(direct ? [] : ['  間接の出典は置き換えず、新版を直接の参照に加えます。']),
    row('  別の依頼を作る例', command),
  ];
}
