import type { Check } from '@sacty/contracts/job';
import type { Detail } from '@sacty/contracts/task';

import { row, shortDigest } from '../extra/output.js';
import { comparisonLines } from './comparison.js';
import { exchangeLines } from './exchange.js';
import { brief, excerpt, reviewLabel } from './labels.js';

/** The current version of the change and what has been established about it. */
export function evidenceLines(detail: Detail): string[] {
  const { task, comparisons = [], decision, test_edits: edits = [] } = detail;
  const { checks = [], check_notes: notes = [], input, reviews = {} } = task;
  const lines = [...candidateLines(detail), ...checks.flatMap(checkLines)];
  lines.push(...comparisons.flatMap((comparison) => comparisonLines(comparison, false)));
  for (const { file, line, ref } of edits) {
    lines.push(row('失敗ログに出たテスト行が変わりました', `${file}:${line}（原文 ${ref}）`));
  }
  lines.push(...notes.map((note) => row('検証時の注意', note)));
  if (checks.length > 0) lines.push(row('検証ログ', `logs ${task.id}`));
  for (const lens of input.lenses) {
    if (!Object.hasOwn(reviews, lens)) continue;
    const { verdict, summary } = reviews[lens].opinion;
    lines.push(row(reviewLabel(task), `${lens}  ${verdict}  ${summary}`));
  }
  for (const { criterion, file, line, detail: text, evidence } of decision.blockers ?? []) {
    lines.push(row('要修正', `条件 ${criterion} · ${file}:${line}  ${text}  ${evidence}`));
  }
  return lines;
}

function candidateLines({ exchange, revised, task }: Detail): string[] {
  const { candidate } = task;
  const lines: string[] = [];
  if (candidate !== undefined) {
    const { summary, paths, added, deleted, digest, size_notice: notice } = candidate;
    lines.push('');
    if (exchange !== undefined) lines.push(...exchangeLines(exchange));
    // The author wrote this before the verification. A reply with a new version has the same text.
    if (exchange?.latest?.kind !== 'candidate') lines.push(row('実装担当の報告（この版の作成時）', summary));
    lines.push(`変更 ${paths.length} ファイル ＋${added} −${deleted}  ${shortDigest(digest)}`);
    if (notice) lines.push(row('規模の目安', notice));
  }
  if (revised !== undefined) {
    const { summary, changed = [], dropped = [] } = revised;
    lines.push(summary);
    if (changed.length > 0) lines.push(row('変わったファイル', changed.join('、')));
    if (dropped.length > 0) lines.push(row('差分から外れたファイル', dropped.join('、')));
  }
  if (revised === undefined && exchange === undefined) return lines;
  return [...lines, row('以前の指摘とその後の記録', `history ${task.id}`)];
}

function checkLines({ command, exit, output }: Check, index: number): string[] {
  const line = row(`検証 ${index + 1}`, `${brief(command.join(' '))}  exit ${exit}`);
  return exit === 0 || output === '' ? [line] : [line, excerpt(output)];
}
