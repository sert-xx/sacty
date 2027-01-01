import type { Config } from '@sacty/contracts/config';
import type { PendingPage, Task } from '@sacty/contracts/task';

import { pageTargets } from '@sacty/domain/project/features';

import { row } from '../extra/output.js';

/** A second write could create the page twice, so none is offered. */
export function pendingLines({ id, revision }: Task, { target, edition, id: known }: PendingPage): string[] {
  const page = known ? '' : ' -page-id 作成されたページのID';
  return [
    '',
    row(target, `資料版 ${edition} の反映結果が未確認です。再送せず、ページを確認してください。`),
    row('照合', `page-reconcile ${id} -rev ${revision}${page}`),
    // The confirmations are named, but not part of a command that can be copied unread.
    row('未反映の場合', `page-release ${id} -rev ${revision} -edition ${edition}`),
    '  処理の停止を確かめたら -stopped、資料版がどこにもないことを確かめたら -absent を付けます。',
    '  閲覧を制限されたページも見られる人が、公開先、改名・移動先、変更履歴、ゴミ箱を資料版で探してください。',
    '  自動の確認では、改名・移動・編集されたページや制限されたページを見落とすことがあります。分からなければ解除しません。',
  ];
}

/** Where the draft of a page has been published, and how to continue. */
export function pageLines(task: Task, config: Config | undefined): string[] {
  const { id, page_pending: pending, page_results: results = [] } = task;
  if (pending !== undefined) return pendingLines(task, pending);
  const lines = results.flatMap(({ ref, target, edition, url }) => [
    '',
    row('照合済み', ref, target, `資料版 ${edition}`, url),
  ]);
  const targets = config ? Object.keys(pageTargets(config, task)).sort() : [];
  if (targets.length === 0) return lines;
  return [
    ...lines,
    '',
    row('公開先', targets.join('、')),
    row('事前確認', `page-preview ${id} -target ${targets[0]}`),
  ];
}
