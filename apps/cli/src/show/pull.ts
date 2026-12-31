/** What a person learns about a change that is decided on GitHub instead of here. */
import { ActionKind, type Detail, type PullRequestStatus, State, type Task } from '@sacty/contracts/task';
import { overtaken } from '@sacty/domain/task';

import { pullStatus, row, shortDigest } from '../extra/output.js';

const advice: Readonly<Record<PullRequestStatus, string>> = {
  open: 'GitHub で差分を確認し、承認とマージをします。レビューの承認だけでは納品は完了しません。自動ではマージしません。',
  closed: '納品は完了していません。続けるなら、GitHub で PR を開き直してから照合します。',
  changed:
    '納品は完了していません。PR の内容が、検証して発行した版と一致しません。マージ済みでも、発行した版の納品とは扱いません。GitHub で変更を確かめてください。',
  merged: '発行した版がマージされ、納品は完了しました。',
};

/**
 * Whether a revision is on its way to the pull request, which still has the version
 * before it. Nobody should merge that one or start another pull request meanwhile.
 */
export function updatesPull(task: Task): boolean {
  const { pr_first: first, pr_previous: previous, state } = task;
  if (first !== true || previous === undefined || overtaken(task)) return false;
  return state !== State.published && state !== State.canceled;
}

/** Whatever becomes of a revision, the pull request stays. Empty without one on its way. */
export function keptLines(task: Task): string[] {
  if (!updatesPull(task)) return [];
  const advice = '前に発行した PR は残っています。更新が終わるまで、マージや下書きの解除はしません';
  return [row('前に発行した版', shortDigest(task.pr_previous ?? ''), advice)];
}

/** Named from the start, because nobody is asked again before the draft is written. */
export function methodLines(task: Task): string[] {
  const { github = '', pr_first: first } = task;
  if (first !== true) return [];
  const result = updatesPull(task) ? '同じドラフト PR を更新' : 'ドラフト PR を作成';
  // After the merge of the version before, nothing is written any more.
  const plan = overtaken(task) ? [] : [`検証と内部の判断を通過すると、差分の承認を待たずに${result}`];
  return [
    row('納品方式', 'PR 方式', github, ...plan),
    row('差分の承認先', 'GitHub の PR', '画面と CLI では差分を承認できません'),
  ];
}

/** Whether a person can still approve the published version on GitHub, as far as is known. */
export function awaitsMerge({ pr_first: first, pr_status: status = 'open', state }: Task): boolean {
  return first === true && state === State.published && status === 'open';
}

/** The result of the last look at the pull request, and what is left to do. */
export function pullLines({ actions, task }: Detail): string[] {
  const { id, pr_first: first, pr_head: head, pr_status: status, problem, revision, state } = task;
  if (overtaken(task)) return overtakenLines(task);
  if (updatesPull(task)) return updateLines({ actions, task });
  if (first === true && state === State.canceled && task.published_url) {
    if (problem?.code === 'previous_merged') {
      return ['前に発行した版の PR はマージ済みです。今回の修正版は反映されていません。'];
    }
    return ['前に発行した PR は閉じずに残っています。不要なら GitHub で閉じます。'];
  }
  if (first === true && state === State.ready && actions.includes(ActionKind.publish)) {
    // Only a failure leaves the draft to a person.
    if (problem === undefined) return ['ドラフト PR は、稼働中の serve か work が自動で作成します。'];
    return [row('PR の作成', `publish ${id} -rev ${revision}`, '上の理由を解消してから、もう一度作成します')];
  }
  const result = pullStatus(task);
  if (result === undefined) return [];
  const version = head === undefined ? [] : [`発行した先端 ${shortDigest(head)}`];
  const lines = [row('PR の照合結果', result, ...version), advice[status ?? 'open']];
  if (status !== 'merged' && actions.includes(ActionKind.reconcile)) {
    lines.push(row('照合', `reconcile ${id} -rev ${revision}`, 'マージなど、PR の今の状態を確かめます'));
  }
  if (actions.includes(ActionKind.revise)) {
    // The request is accepted for one that is no draft any more, and only the update would fail.
    lines.push(
      row('修正', `revise ${id} -rev ${revision} -note '…'`, '同じドラフト PR を更新します'),
      '  終わるまで今の版をマージしません。下書きを解除した PR は更新できません。',
    );
  }
  return lines;
}

/** The pull request takes nothing more, so the only ways on are the patch and another request. */
function overtakenLines({ id, pr_previous: previous = '', revision }: Task): string[] {
  const missing = '今回の修正版は含まれず、承認も納品もされていません';
  return [
    row('マージ済みの版', shortDigest(previous), `前に発行した版です。${missing}`),
    row('修正版の受け取り', `patch ${id}`, '取り消すと、このコマンドでは受け取れません'),
    '  受付時のコミットからの差分で、マージ済みの内容も含みます。そのまま適用せず、足りない変更を確かめます。',
    '続きは、マージ後の基準ブランチで新しい依頼にします。Issue は指定せず、残った変更を書きます。',
    row('この依頼を終える', `cancel ${id} -rev ${revision}`),
  ];
}

function updateLines({ actions, task }: Pick<Detail, 'actions' | 'task'>): string[] {
  const { id, problem, revision, state } = task;
  const lines = keptLines(task);
  if (state !== State.ready || !actions.includes(ActionKind.publish)) return lines;
  if (problem === undefined) {
    return [...lines, '同じドラフト PR を、稼働中の serve か work が自動で更新します。'];
  }
  return [
    ...lines,
    '別の PR は作りません。先に GitHub で PR の状態を確かめ、閉じたか下書きを解除しただけなら、開いた下書きに戻します。',
    row('PR の更新', `publish ${id} -rev ${revision}`, '上の理由を解消してから、もう一度更新します'),
  ];
}
