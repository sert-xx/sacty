import { ActionKind, type Candidate, type Detail } from '@sacty/contracts/task';

import { row, shortDigest } from '../extra/output.js';
import { exchangeName } from './exchange.js';
import { splitAnswers } from './labels.js';
import { awaitsMerge, isHeld } from './pull.js';

/**
 * What an approval decides, next to the command for it. The overview explains
 * every caution further up, so this only counts them. An approval on GitHub
 * leaves the same open, but has no command here.
 */
export function approvalLines(detail: Detail): string[] {
  const candidate = approvable(detail);
  if (candidate === undefined) return [];
  const { id, pr_first: first, revision } = detail.task;
  const found = cautions(detail);
  const lines = found.length === 0 ? [] : [row('承認の前に確認', `${found.join(' / ')}（内容は上）`)];
  lines.push(...scopeLines(detail, '範囲は上'));
  if (first === true) return lines;
  // Without the revision, the command would approve whatever version is the latest by then.
  const scope = `差分 ${shortDigest(candidate.digest)} だけを承認し、PR は作成しません`;
  return [...lines, row('承認', `accept ${id} -rev ${revision}`, scope)];
}

/** Neither the agents nor the checks have seen the rest of the repository. */
export function scopeLines(detail: Detail, place: string): string[] {
  if (approvable(detail) === undefined || !detail.task.source_paths?.length) return [];
  return [row('取得範囲の外', `利用や影響は未確認です（${place}）`)];
}

/** The version that a person can approve now, either here or on GitHub. */
function approvable(detail: Detail): Candidate | undefined {
  const { actions, task } = detail;
  const open = task.pr_first === true ? awaitsMerge(task) : actions.includes(ActionKind.accept);
  return open && !isHeld(detail) ? task.candidate : undefined;
}

function cautions(detail: Detail): string[] {
  const { comparisons = [], exchange, reconsideration, task, test_edits: edits = [], withdrawn = [] } = detail;
  const counts: [string, number][] = [
    ['検証時の注意', task.check_notes?.length ?? 0],
    ['比較できなかった検証', comparisons.filter(({ rows = [] }) => rows.length === 0).length],
    ['失敗ログに出たテスト行の変更', edits.length],
    ['撤回した問題', withdrawn.length],
    ['未実施の作業への回答', splitAnswers(task.answers).unmet.length],
  ];
  const texts = counts.filter(([, count]) => count > 0).map(([name, count]) => `${name} ${count} 件`);
  if (exchange !== undefined) texts.unshift(exchangeName(exchange));
  if (reconsideration !== undefined) texts.push('以前の指摘の解消が未確認');
  else if (inconclusive(detail)) texts.push('操作の比較が未確認');
  return texts;
}

/** A skipped comparison did not apply to the change, so nothing about it is open. */
function inconclusive({ current_behavior_id: id, task }: Detail): boolean {
  if (id === undefined) return false;
  const status = task.behavior?.find((run) => run.id === id)?.status;
  return status === 'unknown' || status === 'unstable_base' || status === 'no_input';
}
