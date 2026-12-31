// PR で承認する人が、指摘の確認と、変わった動作、変わらなかった動作を読むための記録。
// 記録のない動作を、維持したとは書かない。合否とマージの可否は、ここでは決めない。

import { read, type Text, text } from '@/lib/locale';
import { approvesOnPull, type PullPhase, pullPhase, reviewsPull } from '@/lib/publication';
import { measuredRun, sharedCautions } from './cautions';
import { conclusive, currentOperation, list, type ReportGroup, reportGroups, type Status } from './model';
import { visible } from './pull';
import type { ComparisonView, DetailView, TaskView } from './types';

type ExampleRow = NonNullable<ComparisonView['rows']>[number];

export interface PullProof {
  /** どの版の記録か。PR の今の先端と同じとは限らない。 */
  scope: string;
  /** 以前に採用した指摘の確認と、既存の動作についての観測。 */
  groups: readonly ReportGroup[];
  /** 同じ検証が、変更前と候補で出した結果。 */
  changed: readonly ExampleRow[];
  kept: readonly ExampleRow[];
  /** 変更前と候補で結果が安定した操作の比較。 */
  operation: (Status & { text: string }) | null;
  cautions: readonly string[];
}

const ISSUED = text('発行した版の記録です。', 'These records are for the issued version.');
const UNISSUED = text(
  'まだ PR に入っていない版の記録です。',
  'These records are for a version that is not in the PR yet.',
);
const SCOPES: Readonly<Record<PullPhase, Text>> = {
  waiting: UNISSUED,
  failed: UNISSUED,
  publishing: UNISSUED,
  unconfirmed: text(
    'PR に入ったかを確認できていない版の記録です。',
    'These records are for a version that has not been confirmed to be in the PR.',
  ),
  overtaken: text(
    'マージされた PR に入っていない修正版の記録です。',
    'These records are for a revision that is not in the merged PR.',
  ),
  open: ISSUED,
  closed: ISSUED,
  merged: ISSUED,
  changed: text(
    `${ISSUED.ja}PR の今の先端は別の版なので、当てはまるとは限りません。`,
    `${ISSUED.en} The current head of the PR is a different version, so they may not apply to it.`,
  ),
  unknown: text(
    `${ISSUED.ja}PR の今の先端と同じかは確認できていません。`,
    `${ISSUED.en} Whether the current head of the PR is the same version has not been confirmed.`,
  ),
};

/** 差分を作り直している間は、残っている記録がどの版のものか紛らわしいので示さない。 */
function scopeOf(t: TaskView): string | null {
  if (!approvesOnPull(t) || !t.candidate) return null;
  if (reviewsPull(t)) return read(ISSUED);
  const phase = pullPhase(t);
  return phase && read(SCOPES[phase]);
}

const SHOWN_REPORTS = ['earlier', 'maintenance'];

/** 示せる記録がなければ null。 */
export function pullProof(view: DetailView): PullProof | null {
  const { judgment, task: t } = view;
  const scope = scopeOf(t);
  if (!scope) return null;
  // 採否を決めた判断が使った報告だけを示す。PR の投稿を読んだ AI の文も含む。
  const reports = judgment && list(t.decisions).at(-1)?.reports;
  const received = reportGroups(visible(reports), visible(judgment), true).filter((group) => group.received);
  const groups = SHOWN_REPORTS.flatMap((lens) => received.filter((group) => group.lens === lens));
  const examples = list(view.comparisons).flatMap(({ rows }) => list(rows));
  const changed = examples.filter(({ after, before }) => before !== after);
  const kept = examples.filter(({ after, before }) => before === after);
  const run = measuredRun(view);
  const operation = run && conclusive(run) ? currentOperation(view) : null;
  const cautions = sharedCautions(view);
  if (!operation && ![groups, examples, cautions].some((rows) => rows.length > 0)) return null;
  return { scope, groups, changed, kept, operation, cautions };
}
